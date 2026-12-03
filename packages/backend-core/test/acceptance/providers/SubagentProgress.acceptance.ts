import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_PROGRESS_ACCEPTANCE === 'true';
const protocol = process.env.GAIA_SUBAGENT_PROGRESS_PROTOCOL ?? 'responses';
const provider = process.env.GAIA_SUBAGENT_PROGRESS_PROVIDER ?? 'azure';
const specialist = process.env.GAIA_SUBAGENT_PROGRESS_SPECIALIST;

(enabled ? describe : describe.skip)('Live retained worker progress through GAIA Runs', function () {
  this.timeout(720_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  const parents: string[] = [];
  let failed = false;
  const model = progressModel(provider, protocol);
  const highReasoning = provider === 'azure' && protocol === 'responses';

  before(async () => {
    assert(['azure', 'google', 'anthropic'].includes(provider), 'Choose an explicit supported provider');
    assert(provider === 'azure' ? ['responses', 'chat_completions', 'messages'].includes(protocol)
      : protocol === 'native', 'Choose a supported provider protocol; Google and Anthropic use native');
    let keys = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];
    if (provider === 'google') keys = ['GOOGLE_AI_API_KEY'];
    else if (provider === 'anthropic') keys = ['ANTHROPIC_API_KEY'];
    for (const key of keys) assert(process.env[key]?.trim(), `Missing ${key}`);
    assert(!specialist || (specialist === 'anthropic' && provider === 'azure'), 'The cross-provider profile uses an explicit Azure parent and Anthropic specialist');
    if (specialist) assert(process.env.ANTHROPIC_API_KEY?.trim(), 'Missing ANTHROPIC_API_KEY');
    fixture = await startSubagentBackendFixture({ liveProvider: provider as 'azure' | 'google' | 'anthropic', model, modelRequestLimit: 32,
      reportReplyGate: true,
      startupTimeoutMs: 300_000,
      subagentPolicy: { maxConcurrent: 3, maxTotal: 8, maxReservedInputTokens: 67_108_864 },
      providerEnvironment: {
        ...Object.fromEntries(keys.map(key => [key, process.env[key]!])),
        ...(provider === 'azure' && protocol !== 'responses' ? { AZURE_ACCEPTANCE_PROTOCOL: protocol } : {}),
      }, ...(specialist ? { additionalLiveProviders: [{ provider: 'anthropic' as const, model: 'anthropic/claude-sonnet-4-6',
        environment: { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY! } }] } : {}) });
  });

  afterEach(function () { if (this.currentTest?.state === 'failed') failed = true; });
  after(async () => {
    for (const id of parents) await fixture?.request(`/runs/${id}/cancel`, {}).catch(() => undefined);
    if (failed && fixture) console.info(JSON.stringify({ diagnosticsDirectory: fixture.diagnosticsDirectory }));
    await fixture?.close({ preserveDirectory: failed });
  });

  it('reports progress, publishes an interim parent update and recalls worker context from a later parent Run', async () => {
    const marker = `retained-${randomUUID()}`;
    let assistantId: string | undefined;
    if (specialist) {
      const assistant = await fixture.request('/assistants', {
        name: 'Disposable reporting specialist', description: 'Cross-provider acceptance only',
        model: 'anthropic/claude-sonnet-4-6', tools: [],
        instructions: 'Complete each assignment and report meaningful progress with subagent_report. Retain your conversation context for later assignments.',
      });
      assert.equal(assistant.status, 200);
      assistantId = String(assistant.value.id);
    }
    const conversation = await fixture.request('/conversations', { title: 'Disposable retained worker qualification', model, delegation: { enabled: true } });
    assert.equal(conversation.status, 200);
    const first = await run(String(conversation.value.id),
      `Spawn exactly one worker${assistantId ? ` using assistantId ${assistantId}` : ''}. Its assignment is: "Remember marker ${marker}. First call subagent_report with a brief progress message saying you are checking the arithmetic; `
      + 'then calculate 173 times 219 and return the product and the marker." '
      + 'Use subagent_wait to receive progress and completion. When progress arrives, call subagent_update with a short interim update for the user. '
      + 'A report is not completion: wait again if needed, then give the final product and marker. Do not close the worker.');
    const workers = rows((await fixture.request(`/runs/${first}/subagents`)).value.subagents);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].assistantId, assistantId);
    assert.equal(workers[0].model, specialist ? 'anthropic/claude-sonnet-4-6' : model);
    const workerId = String(workers[0].id);
    assert.equal(workers[0].state, 'open');
    const workerName = workers[0].name;
    assert.equal(typeof workerName, 'string');
    assert(String(workerName).trim() && String(workerName).length <= 80, 'The model must choose a bounded subagent name');
    const firstDetail = (await fixture.request(`/subagents/${workerId}`)).value;
    const reports = rows(firstDetail.reports);
    assert(reports.length > 0 && reports.every(report => report.parentRunId === first));
    const firstResult = JSON.stringify((await fixture.request(`/runs/${first}/result`)).value);
    assert(/\b37,?887\b/.test(firstResult) && firstResult.includes(marker));
    const events = await fixture.readEvents(first);
    assert(events.includes('event: subagent.progress'));
    assert(events.includes('subagent_update_'), 'Parent must publish an explicit nonterminal update');

    await fixture.restart();
    const second = await run(String(conversation.value.id),
      'Use subagent_list to find the existing open worker from our previous task. Do not spawn a new one. '
      + 'Send it this exact assignment using subagent_message: "What marker and product did you remember from your previous assignment? '
      + 'Call subagent_report with a brief progress update before returning them." '
      + 'Use subagent_wait for progress and results; publish a short subagent_update when progress arrives. '
      + 'Return the remembered marker and product. Do not close the worker.');
    const reused = rows((await fixture.request(`/runs/${second}/subagents`)).value.subagents);
    assert.deepEqual(reused.map(worker => worker.id), [workerId]);
    assert.equal(reused[0].parentRunId, first);
    assert.equal(reused[0].name, workerName, 'Restart and a new parent assignment must preserve the name');
    const history = rows((await fixture.request(`/subagents/${workerId}/runs`)).value.runs);
    assert.equal(history.length, 2);
    assert.deepEqual(history.map(child => child.parentRunId), [first, second]);
    const transcript = rows((await fixture.request(`/conversations/${firstDetail.conversationId}/messages?includeIntermediate=true`)).value);
    const acceptedAssignment = transcript.find(message => message.id === history[1].triggerMessageId);
    assert(acceptedAssignment, 'The accepted follow-up must exist in canonical worker history');
    const assignmentText = JSON.stringify(acceptedAssignment.content);
    assert(!assignmentText.includes(marker) && !/\b37,?887\b/.test(assignmentText), 'The new assignment must not supply the remembered values');
    const childResult = JSON.stringify((await fixture.request(`/runs/${history[1].id}/result`)).value);
    assert(childResult.includes(marker) && /\b37,?887\b/.test(childResult), 'The reused child itself must recall its context');
    const result = JSON.stringify((await fixture.request(`/runs/${second}/result`)).value);
    assert(result.includes(marker) && /\b37,?887\b/.test(result), 'The follow-up must recall values absent from its assignment');
    const after = rows((await fixture.request(`/subagents/${workerId}`)).value.reports);
    assert(after.some(report => report.parentRunId === second));
    const resumedEvents = await fixture.readEvents(second);
    assert(resumedEvents.includes('event: subagent.progress') && resumedEvents.includes('subagent_update_'));
    assert.equal((await fixture.request(`/runs/${first}`)).value.status, 'completed');
    console.info(JSON.stringify({ provider, protocol, model, specialist, reasoning: highReasoning ? 'high' : undefined,
      parentRunIds: parents, workerId, childRuns: history.length, reports: after.length, contextRetained: true, restarted: true, stableName: true, result: 'passed' }));
  });

  it('attributes progress from three concurrent subagents without confusing reports with final results', async () => {
    const marker = `concurrent-${randomUUID()}`;
    const assignments = [
      { name: 'Cedar', expression: 'sum of integers 1 through 30', total: 465 },
      { name: 'Maple', expression: 'sum of squares of integers 1 through 12', total: 650 },
      { name: 'Birch', expression: 'sum of cubes of integers 1 through 8', total: 1296 },
    ];
    const conversation = await fixture.request('/conversations', {
      title: 'Disposable concurrent subagent reporting', model, delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200);
    let peakActive = 0;
    const relayedWhilePending = new Set<string>();
    let parentId: string;
    await fixture.armReportReplies();
    try {
      parentId = await run(String(conversation.value.id),
        'Delegate these three independent checks, submitting all three subagent_spawn calls before waiting. '
        + assignments.map(({ name, expression }) => `The ${name} check: calculate the ${expression}; independently verify it using another method. `
          + `Include ${name} and ${marker} in its assignment and final answer. The assignment must explicitly instruct the subagent to include ${name} in every subagent_report message.`).join(' ')
        + 'Each subagent should use subagent_report for a meaningful finding or milestone before its final answer, '
        + 'identifying its check name in the report. No external tools or saved Assistants are needed. '
        + 'Use subagent_wait to receive reports and results. Publish concise subagent_update messages in your own words '
        + 'when findings arrive, naming the relevant check so the user can distinguish them. A report is not completion. '
        + 'Continue waiting until all three assignments finish, then give a final table with each check and its verified total. '
        + 'Do not create additional subagents or follow-up assignments.', async id => {
          const current = rows((await fixture.request(`/runs/${id}/subagents`)).value.subagents);
          const running = current.filter(worker => worker.currentRunStatus === 'running').length;
          peakActive = Math.max(peakActive, running);
          if (current.length !== assignments.length || running < 2) return;
          const events = parseRunEvents(await fixture.readEventSnapshot(id));
          for (const { name } of assignments) {
            const reportIndex = events.findIndex(event => {
              const message = (event.payload.report as { message?: unknown } | undefined)?.message;
              return event.type === 'subagent.progress' && typeof message === 'string' && message.includes(name);
            });
            if (reportIndex >= 0 && events.some((event, index) => index > reportIndex
              && event.type === 'message.intermediate.delta' && String(event.payload.contentItemId).startsWith('subagent_update_')
              && typeof event.payload.text === 'string' && event.payload.text.includes(name))) relayedWhilePending.add(name);
          }
          if (relayedWhilePending.size >= 2) await fixture.releaseReportReplies();
        });
    } finally {
      await fixture.releaseReportReplies();
    }
    const workers = rows((await fixture.request(`/runs/${parentId}/subagents`)).value.subagents);
    assert.equal(workers.length, assignments.length);
    assert(workers.every(worker => typeof worker.name === 'string' && worker.name.trim() && worker.name.length <= 80));
    assert(peakActive >= 2, `Expected overlapping running child Runs, observed ${peakActive}`);
    assert(relayedWhilePending.size >= 2, 'At least two named findings must reach the user while child work remains unfinished');
    const childIds = new Set<string>();
    const checks = new Set<string>();
    const events = parseRunEvents(await fixture.readEvents(parentId));
    const parentUpdates = events.filter(event => event.type === 'message.intermediate.delta'
      && String(event.payload.contentItemId).startsWith('subagent_update_'));
    const updates = parentUpdates.map(event => typeof event.payload.text === 'string' ? event.payload.text : '').join('\n');
    assert(updates.trim(), 'The parent must relay a nonterminal progress update');
    const firstReport = events.findIndex(event => event.type === 'subagent.progress');
    const firstUpdate = events.indexOf(parentUpdates[0]);
    assert(firstReport >= 0 && firstReport < firstUpdate && firstUpdate < events.findIndex(event => event.type === 'run.completed'),
      'A report must reach the parent before its intermediate update, which must precede completion');
    assert(assignments.filter(({ name }) => updates.includes(name)).length >= 2,
      'Parent updates must distinguish findings from more than one subagent by check name');

    for (const worker of workers) {
      const detail = (await fixture.request(`/subagents/${worker.id}`)).value;
      const assignment = assignments.find(({ name }) => String(detail.assignment).includes(name));
      assert(assignment, 'Each subagent must have one identifiable assigned check');
      assert(!checks.has(assignment.name), 'Each check must belong to a distinct subagent');
      checks.add(assignment.name);
      const history = rows((await fixture.request(`/subagents/${worker.id}/runs`)).value.runs);
      assert.equal(history.length, 1);
      assert.equal(history[0].status, 'completed', 'The parent must wait for each child to finish');
      const childId = String(history[0].id);
      assert(!childIds.has(childId));
      childIds.add(childId);
      const reports = rows(detail.reports);
      assert(reports.length > 0, `${assignment.name} must report before returning its final result`);
      assert.equal(new Set(reports.map(report => report.id)).size, reports.length);
      assert(reports.every(report => report.subagentId === worker.id && report.childRunId === childId && report.parentRunId === parentId));
      assert(reports.every(report => String(report.message).includes(assignment.name)), 'Reports must remain attributable to their own check');
      const result = finalText((await fixture.request(`/runs/${childId}/result`)).value);
      assert(result.includes(marker) && result.includes(assignment.name) && result.includes(String(assignment.total)));
      assert(!updates.includes(String(worker.id)) && !updates.includes(childId), 'User updates should not expose internal execution IDs');
    }
    const final = finalText((await fixture.request(`/runs/${parentId}/result`)).value);
    assert(assignments.every(({ name, total }) => final.split('\n').some(line => line.includes(name) && line.includes(String(total)))),
      'Every final table row must associate the check with its own verified total');
    console.info(JSON.stringify({ provider, protocol, model, reasoning: highReasoning ? 'high' : undefined,
      parentRunId: parentId, subagents: workers.length, peakSimultaneousRunningChildRuns: peakActive,
      controlledPendingWindow: true, namedUpdatesWhilePending: relayedWhilePending.size,
      attributedProgress: true, result: 'passed' }));
  });

  async function run(conversationId: string, task: string, observe?: (runId: string) => Promise<void>): Promise<string> {
    const started = await fixture.request('/runs', { conversationId, model, tools: [], providerStreamingEnabled: true,
      settings: { maxTokens: 4096, ...(highReasoning ? { reasoningEffort: 'high' } : {}) },
      content: [{ type: 'text', text: task }] });
    assert.equal(started.status, 202, JSON.stringify(started.value));
    const id = String(started.value.runId);
    parents.push(id);
    const deadline = Date.now() + 240_000;
    let lastObservedAt = 0;
    while (Date.now() < deadline) {
      const current = (await fixture.request(`/runs/${id}`)).value;
      if (['completed', 'failed', 'cancelled'].includes(String(current.status))) {
        assert.equal(current.status, 'completed', `Run did not complete: ${current.errorCode ?? current.status}`);
        return id;
      }
      if (observe && Date.now() - lastObservedAt >= 1000) {
        await observe(id);
        lastObservedAt = Date.now();
      }
      await delay(250);
    }
    throw new Error(`Run exceeded live qualification deadline: ${id}`);
  }
});

function rows(value: unknown): Array<Record<string, unknown>> {
  assert(Array.isArray(value));
  return value as Array<Record<string, unknown>>;
}

function finalText(result: Record<string, unknown>): string {
  const message = result.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
  return (message?.content?.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n') ?? '')
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
}

function parseRunEvents(events: string): Array<{ type: string; payload: Record<string, unknown> }> {
  return events.split(/\r?\n\r?\n/).flatMap(block => {
    const lines = block.split(/\r?\n/);
    const type = lines.find(line => line.startsWith('event: '))?.slice(7);
    const data = lines.find(line => line.startsWith('data: '))?.slice(6);
    return type && data ? [{ type, payload: JSON.parse(data) as Record<string, unknown> }] : [];
  });
}

function progressModel(provider: string, protocol: string): string {
  if (provider === 'google') return 'google/gemini-3.8-flash';
  if (provider === 'anthropic') return 'anthropic/claude-sonnet-4-6';
  if (protocol === 'messages') return 'azure/claude-sonnet-5';
  if (protocol === 'chat_completions') return 'azure/gpt-4.1';
  return 'azure/gpt-6.1-sol';
}
