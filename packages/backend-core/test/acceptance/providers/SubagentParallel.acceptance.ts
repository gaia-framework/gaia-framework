import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { assertParallelChildResult, assertParallelParentResult } from './support/SubagentParallelResults.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_PARALLEL_ACCEPTANCE === 'true';
const model = 'azure/gpt-6.1-sol';
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Ten-worker Azure high delegation', function () {
  this.timeout(660_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let parentId: string | undefined;
  let completed = false;
  let marker: string;

  before(async () => {
    const required = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'];
    for (const name of required) assert(process.env[name], `Missing ${name}`);

    fixture = await startSubagentBackendFixture({
      liveProvider: 'azure', model,
      providerEnvironment: Object.fromEntries(required.map(name => [name, process.env[name]!])),
      modelRequestLimit: 32, startupTimeoutMs: 300_000,
      subagentPolicy: { maxConcurrent: 10, maxTotal: 10, maxAdmissions: 16,
        maxReservedInputTokens: 67_108_864, maxTaskDurationMs: 240_000 },
    });
    console.info('Azure parallel candidate ready; no provider request started yet.');
  });

  afterEach(async function () {
    if (this.currentTest?.state !== 'failed' || !fixture || !parentId) return;
    const response = await fixture.request(`/runs/${parentId}/subagents`);
    if (response.status !== 200 || !Array.isArray(response.value.subagents)) {
      console.info(JSON.stringify({ case: 'parallel-child-diagnostic-unavailable', status: response.status }));
      return;
    }
    const workers = response.value.subagents as Row[];
    for (const worker of workers) {
      const runId = worker.currentRunId ?? worker.latestRunId;
      const result = typeof runId === 'string' && runId ? (await fixture.request(`/runs/${runId}/result`)).value : {};
      console.info(JSON.stringify({ case: 'parallel-child-diagnostic', workerId: worker.id,
        status: worker.currentRunStatus ?? worker.latestRunStatus, text: visibleResultText(result).slice(-6000) }));
    }
  });

  after(async () => {
    try {
      if (fixture && parentId && !completed) await fixture.request(`/runs/${parentId}/cancel`, {});
    } finally {
      await fixture?.close();
    }
  });

  it('joins ten independent assignments with varied work and retains every result', async () => {
    marker = `parallel-${randomUUID()}`;
    const conversation = await fixture.request('/conversations', {
      title: 'Disposable ten-worker Azure qualification', model, delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200);
    const started = await fixture.request('/runs', {
      conversationId: conversation.value.id, model,
      settings: { reasoningEffort: 'high', maxTokens: 4096 }, tools: [], providerStreamingEnabled: true,
      content: [{ type: 'text', text: assignment(marker) }],
    });
    assert.equal(started.status, 202);
    parentId = String(started.value.runId);
    console.info(JSON.stringify({ case: 'parallel-parent-accepted', parentId }));

    const deadline = Date.now() + 240_000;
    let peakActive = 0;
    let sawMixedCompletion = false;
    let terminal: Row | undefined;

    while (Date.now() < deadline) {
      const parent = await fixture.request(`/runs/${parentId}`);
      assert.equal(parent.status, 200);
      const listed = await fixture.request(`/runs/${parentId}/subagents`);
      assert.equal(listed.status, 200);
      const workers = listed.value.subagents as Row[];
      const active = workers.filter(worker => worker.currentRunStatus === 'running').length;
      const finished = workers.filter(worker => worker.latestRunStatus === 'completed').length;
      peakActive = Math.max(peakActive, active);
      sawMixedCompletion ||= active > 0 && finished > 0;

      if (['completed', 'failed', 'cancelled'].includes(String(parent.value.status))) {
        terminal = parent.value;
        break;
      }

      // Two authenticated reads per observation must fit the normal API rate limit throughout this bounded campaign.
      await delay(1000);
    }

    assert(terminal, 'The bounded live campaign must settle');
    assert.equal(terminal.status, 'completed', JSON.stringify({ status: terminal.status, errorCode: terminal.errorCode }));
    const workers = (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as Row[];
    assert.equal(workers.length, 10, 'The real parent must admit all ten independent workers');
    assert(peakActive >= 5, `Expected at least five simultaneously running child Runs, observed ${peakActive}`);
    assert(sawMixedCompletion, 'Some child Runs must finish while others continue working');
    console.info(JSON.stringify({ case: 'parallel-live-overlap', workers: workers.length, peakActive, sawMixedCompletion }));

    const seen = new Set<number>();
    for (const worker of workers) {
      assert.equal(worker.model, model);
      const history = (await fixture.request(`/subagents/${worker.id}/runs`)).value.runs as Row[];
      assert.equal(history.length, 1);
      assert.equal(history[0].status, 'completed');
      const result = visibleResultText((await fixture.request(`/runs/${history[0].id}/result`)).value);
      const index = assertParallelChildResult(result, marker);
      assert(!seen.has(index), 'Each child must return its own unique assignment marker');
      seen.add(index);
    }

    const answer = visibleResultText((await fixture.request(`/runs/${parentId}/result`)).value);
    assertParallelParentResult(answer, marker);
    completed = true;
    console.info(JSON.stringify({ provider: 'azure', model, reasoning: 'high', parentId,
      workers: workers.length, peakSimultaneousRunningChildRuns: peakActive, sawMixedCompletion,
      evidence: 'canonical real-provider Runs; exact provider-entry overlap is covered separately by deterministic barriers',
      result: 'passed', billingVerified: false }));
  });
});

function visibleResultText(result: Row): string {
  const message = result.message as { content?: Array<{ type?: string; text?: string }> } | undefined;
  return message?.content?.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n') ?? '';
}

function assignment(marker: string): string {
  return 'Use subagents to complete exactly ten independent assignments. Submit all ten subagent_spawn calls '
    + 'in one tool-call batch before waiting for any worker; do not serialize them or do their work yourself. '
    + 'Worker i (i=1..10) gets n=10*i and must independently compute the sum of k squared for k=1..n. '
    + 'Each worker must include its exact marker ' + marker + '-worker-NN with its two-digit index NN. '
    + 'Workers 1 and 2 should calculate concisely. Workers 3..10 should also independently verify their result '
    + 'by splitting the range into consecutive groups of ten and checking each group sum, with brief visible progress '
    + 'and a compact verification table. The bigger ranges deliberately require more work. '
    + 'Each final child answer MUST end with exactly one <subagent_result>{"marker":"ITS_EXACT_MARKER","n":NUMBER,"total":NUMBER}</subagent_result> '
    + 'block containing its own marker, integer n and exact integer total. Put progress and verification before this final block; do not wrap intermediate results in these tags. '
    + 'No external tools or saved Assistant are needed. '
    + 'Use subagent_wait to join all ten. Do not create follow-ups or additional workers. '
    + `After every worker completes, return exactly one <subagent_result>{"marker":"${marker}","totals":[{"n":10,"total":NUMBER},...]}</subagent_result> `
    + 'block containing all ten n/total pairs as integers. Do not repeat the child result tags or omit any worker.';
}
