import 'reflect-metadata';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../support/longevity/SubagentLongevitySqlite.ts';
import { VoiceSocketPeer } from '../../../acceptance/voice/support/VoiceSocketPeer.ts';

type Json = Record<string, unknown>;
interface Child { workerId: string; runId: string; approval: Json }
interface Journey { team: boolean; peer: VoiceSocketPeer; conversationId: string; sessionId: string; parentId: string; taskId: string; children: Child[]; calculatorBefore: number }

describe('Child approval through actual voice API, durable Runs and canonical authority (scripted providers only)', function() {
  this.timeout(240_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let token: string;
  let currentJourney: Journey | undefined;
  const receipts: Json[] = [];

  before(async () => {
    fixture = await startSubagentBackendFixture({ scriptedVoice: true, agentTeams: true, preserveFailureArtifacts: true });
    const login = await fetch(`${fixture.base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
      body: JSON.stringify(fixture.credentials),
      signal: AbortSignal.timeout(15_000)
    });

    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0])
      .find(value => value.startsWith('gaia_access=') || value.startsWith('__Host-gaia_access='));

    assert(cookie, 'Only the disposable fixture owner token is used, in memory');
    token = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  });
  afterEach(async function() {
    const current = currentJourney;

    currentJourney = undefined;

    if (current) {
      const snapshot = await fixture.scriptedVoice({ operation: 'snapshot', sessionId: current.sessionId });

      receipts.push({
        test: this.currentTest?.title,
        state: this.currentTest?.state,
        parentId: current.parentId,
        children: current.children,
        snapshot,
        events: current.peer.events
      });

      if (current.peer.session.ready) await current.peer.end();
      else await current.peer.disconnect();

      if (current.parentId) {
        const parent = await request(`/runs/${current.parentId}`);

        if (!terminal(parent)) await request(`/runs/${current.parentId}/cancel`, {});
      }
    }
  });
  after(async () => {
    if (!fixture) return;

    try {
      await writeFile(join(fixture.diagnosticsDirectory, 'scripted-child-voice-receipt.json'), JSON.stringify(receipts, null, 2));
    } finally {
      await fixture.close({ preserveDirectory: true });
    }
  });

  it('keeps simultaneous child approvals distinct, clarifies without consent, approves A and rejects B through voice', async () => {
    const journey = await startJourney();
    const [alpha, beta] = journey.children;
    const before = await snapshot(journey);

    await submit(journey, 'Approve that one.', {
      action: 'clarify',
      taskId: journey.taskId,
      baseTaskRevision: 1,
      clarificationKind: 'approval_selection',
      reason: 'ambiguous_approval_target',
      clarification: 'Which pending calculator action do you mean: Alpha or Beta?'
    });
    await reviewed(journey, before.intents.length + 1);
    const selection = await snapshot(journey);
    const selectionReview = selection.delegations?.find(record =>
      (record.intakeReview as Json | undefined)?.clarificationKind === 'approval_selection');

    assert(selectionReview, 'The real coordinator must accept the pure approval-selection contract');
    const selectionAudit = selectionReview.intakeReview as Json;

    assert.equal(selectionAudit.action, 'clarify');
    assert.equal(selectionAudit.reason, 'ambiguous_approval_target');
    assert.equal(selectionAudit.requestId, undefined, 'Selection clarification cannot choose an approval request');
    assert.equal(selectionReview.runAdmitted, false);
    assert.equal(selectionReview.approvalDecision, undefined);
    assert.equal(selection.delegations?.filter(record => record.runAdmitted === true).length, 1,
      'Selection clarification cannot admit another Run');
    const parentControl = JSON.parse(String(query('SELECT state FROM voice_task_controls WHERE "taskId" = ?', journey.taskId)[0].state)) as Json;

    assert.equal(parentControl.runId, journey.parentId);
    assert.equal(parentControl.state, 'active');
    assert.equal((parentControl.holds as unknown[] | undefined)?.length ?? 0, 0);
    assert(!parentControl.hold, 'Selection clarification cannot install a parent task hold');
    assertPending(alpha);
    assertPending(beta);
    assert.equal(selection.submissions.length, before.submissions.length,
      'An ambiguous parent-level decision without an exact child request must clarify, never pick a child');
    await submit(journey, 'Please repeat alpha’s approval question; I have made no decision.', {
      action: 'clarify',
      taskId: journey.taskId,
      baseTaskRevision: 1,
      approvalRequestId: alpha.approval.approvalRequestId,
      clarificationKind: 'approval_readback',
      clarification: 'Do you approve alpha adding 77 and 3?',
      reason: 'ambiguous_approval_target'
    });
    await reviewed(journey, before.intents.length + 2);
    assertPending(alpha);
    assertPending(beta);
    assert.equal((await snapshot(journey)).submissions.length, before.submissions.length, 'Clarification grants no consent');

    await decide(journey, alpha, 'approve');
    await poll(async () => request(`/runs/${alpha.runId}`), terminal, 'approved alpha completion');
    assertPending(beta);
    await decide(journey, beta, 'reject');
    await assertFinished(journey, alpha, beta);
  });

  it('recovers the same parent and child requests at a higher epoch and requires a current acknowledged readback', async () => {
    const journey = await startJourney();
    const [alpha, beta] = journey.children;
    const identity = journey.peer.session.sessionIdentity!;
    const saved = journey.children.map(child => ({ runId: child.runId, approval: child.approval }));

    await fixture.scriptedVoice({ operation: 'offerAcknowledgments', enabled: false });
    await recover(journey);
    assert.equal(journey.peer.session.sessionIdentity?.sessionId, identity.sessionId);
    assert(journey.peer.session.sessionIdentity!.epoch > identity.epoch);
    await waitForOffers(journey, false);

    for (const child of saved)
      assert.deepEqual((await request(`/runs/${child.runId}/recovery`)).pendingApproval, child.approval);

    await decide(journey, alpha, 'approve', 'I approve alpha adding 77 and 3 before the new readback is acknowledged.');
    assertPending(alpha);
    assertPending(beta);
    assert.equal((await snapshot(journey)).submissions.filter(item => item.runId === alpha.runId).length, 0);
    const current = await snapshot(journey);

    for (const child of journey.children) {
      const persisted = (current.delegations?.find(record => record.runId === journey.parentId && record.status === 'dispatched')
        ?.childApprovalOffers as Record<string, Json> | undefined)?.[String(child.approval.approvalRequestId)];
      const offer = [...current.contexts].reverse().find(item => item.epoch === journey.peer.session.sessionIdentity!.epoch
        && item.commandId === persisted?.commandId);

      assert(offer, 'Recovery must provide the current exact child readback');
      await fixture.scriptedVoice({ operation: 'acknowledge', commandId: offer.commandId });
    }

    await fixture.scriptedVoice({ operation: 'offerAcknowledgments', enabled: true });
    await waitForOffers(journey, true);
    await decide(journey, alpha, 'approve', 'I now approve alpha adding 77 and 3 after the current readback.');
    await decide(journey, beta, 'reject');
    await assertFinished(journey, alpha, beta);
  });

  for (const action of ['approve', 'reject'] as const) {
    for (const phase of ['before', 'after'] as const) {
      it(`does not resend a child ${action} after losing the internal result ${phase} canonical commit and reconnecting`, async () => {
        const journey = await startJourney();
        const [alpha, beta] = journey.children;

        await fixture.scriptedVoice({ operation: 'decisionFault', runId: alpha.runId, action, phase });
        await decide(journey, alpha, action);
        const uncertain = await poll(() => snapshot(journey), value => value.delegations?.some(record =>
          (record.approvalDecision as Json | undefined)?.runId === alpha.runId
          && (record.approvalDecision as Json).state === 'uncertain') === true, 'durable uncertain decision');

        assert.equal(uncertain.submissions.filter(item => item.runId === alpha.runId && item.action === action).length, 1);
        assert.equal(uncertain.submissions.find(item => item.runId === alpha.runId)!.committed, phase === 'after');

        if (phase === 'before') assertPending(alpha);
        else await poll(async () => request(`/runs/${alpha.runId}`), terminal, 'committed child completion');

        await recover(journey);
        await submit(journey, 'What is the current status? Do not repeat my earlier decision.', {
          action: 'none', spokenReply: 'The recorded task state remains available in Activity.'
        });
        await reviewed(journey);
        await decide(journey, alpha, action, `I ${action} alpha adding 77 and 3 again after reconnect.`);
        assert.equal((await snapshot(journey)).submissions.filter(item => item.runId === alpha.runId && item.action === action).length, 1,
          'Neither reconnect, status input nor repeated decision may resend an uncertain operation');
        assertPending(beta);

        if (phase === 'before') {
          assertPending(alpha);
          assertCalculator(alpha, 'pending');
        } else assertCalculator(alpha, action === 'approve' ? 'succeeded' : 'skipped');

        assert.equal((await snapshot(journey)).calculatorExecutions.length - journey.calculatorBefore,
          phase === 'after' && action === 'approve' ? 1 : 0, 'Actual calculator handler executions remain exactly bounded');
      });
    }
  }

  it('keeps the same two team attempts across Live reconnect and applies only the authorized child calculation', async () => {
    const journey = await startJourney(true);
    const [alpha, beta] = journey.children;
    const session = journey.peer.session.sessionIdentity!;
    const path = `/runs/${journey.parentId}/team`;
    const plan = await request(path);
    const ids = (tasks: Json[]) => tasks.map(task => (task.attempts as Json[]).map(attempt => attempt.childRunId));
    assert.deepEqual(ids(plan.tasks as Json[]), [[alpha.runId], [beta.runId]]);
    await recover(journey);
    assert.equal(journey.peer.session.sessionIdentity!.sessionId, session.sessionId);
    assert(journey.peer.session.sessionIdentity!.epoch > session.epoch);
    await waitForOffers(journey, true);
    await decide(journey, alpha, 'approve');
    await poll(() => request(`/runs/${alpha.runId}`), terminal, 'approved team worker completion');
    assertPending(beta);
    await decide(journey, beta, 'reject');
    const parent = await poll(() => request(`/runs/${journey.parentId}`), terminal, 'team completion');
    assert.equal(parent.status, 'completed');
    const final = await request(path);
    assert.equal(final.status, 'partial');
    assert.deepEqual(ids(final.tasks as Json[]), [[alpha.runId], [beta.runId]]);
    assert.deepEqual((final.tasks as Json[]).map(task => task.state), ['accepted', 'abandoned']);
    assertCalculator(alpha, 'succeeded');
    assertCalculator(beta, 'skipped');
    const evidence = await snapshot(journey);
    assert.equal(evidence.calculatorExecutions.length - journey.calculatorBefore, 1);
    assert.deepEqual(evidence.submissions.filter(item => journey.children.some(child => child.runId === item.runId))
      .map(item => [item.runId, item.action, item.committed]), [[alpha.runId, 'approve', true], [beta.runId, 'reject', true]]);
  });

  async function startJourney(team = false): Promise<Journey> {
    const conversation = await request('/conversations', {
      title: 'Disposable child voice authority composition',
      model: 'subagent-fixture/approval',
      delegation: { enabled: true, ...(team && { mode: 'team' }) }
    });
    const conversationId = String(conversation.id);
    const peer = peerFor(conversationId, undefined, team);
    const journey: Journey = {
      team,
      peer,
      conversationId,
      sessionId: '',
      parentId: '',
      taskId: '',
      children: [],
      calculatorBefore: (await fixture.scriptedVoice({ operation: 'snapshot' })).calculatorExecutions.length
    };

    currentJourney = journey;
    await peer.connect();
    journey.sessionId = peer.session.sessionIdentity!.sessionId;
    const input = 'Create the two fixture approval assignments.';

    await fixture.scriptedVoice({
      operation: 'reply',
      input,
      proposal: {
        action: 'new',
        interpretation: 'identified_request',
        requestGoal: 'Complete both fixture approval assignments',
        resolvedInstruction: input
      }
    });
    await peer.session.text(input);
    await peer.wait(() => peer.events.some(event => event.type === 'voice.task.associated'), 'real accepted voice task association', 30_000);
    const association = peer.events.find(event => event.type === 'voice.task.associated')!.payload;
    const parentId = String(association.runId);

    journey.parentId = parentId;
    journey.taskId = String(association.taskId);
    const workers = await poll(async () => (await request(`/runs/${parentId}/subagents`)).subagents as Json[],
      value => value.length === 2 && value.every(worker => worker.currentRunId), 'two simultaneous actual child Runs');
    const children: Child[] = [];

    for (const worker of workers) {
      const runId = String(worker.currentRunId);
      const recovery = await poll(() => request(`/runs/${runId}/recovery`), value => !!value.pendingApproval, 'child pending approval');
      const run = await request(`/runs/${runId}`);

      assert.equal(run.parentRunId, parentId);
      children.push({ workerId: String(worker.id), runId, approval: recovery.pendingApproval as Json });
    }

    children.sort((left, right) => String(workers.find(worker => worker.id === left.workerId)?.name)
      .localeCompare(String(workers.find(worker => worker.id === right.workerId)?.name)));
    assert.notEqual(children[0].approval.approvalRequestId, children[1].approval.approvalRequestId);
    journey.children = children;
    await waitForOffers(journey, true);

    return journey;
  }

  function peerFor(conversationId: string, recoverSessionId?: string, team = false) {
    return new VoiceSocketPeer({
      base: fixture.base,
      token,
      conversationId,
      modelId: 'openai:gpt-live-1.1',
      transport: 'websocket',
      supportsSubagents: true,
      supportsAgentTeams: team,
      recoverSessionId,
      deadline: Date.now() + 120_000
    });
  }
  async function recover(journey: Journey) {
    await journey.peer.disconnect();
    await poll(() => snapshot(journey), value => value.session?.status === 'disconnected', 'old voice transport retirement');
    journey.peer = peerFor(journey.conversationId, journey.sessionId, journey.team);
    await journey.peer.connect();
  }
  async function submit(journey: Journey, input: string, proposal: Json) {
    await fixture.scriptedVoice({ operation: 'reply', input, proposal });
    await journey.peer.session.text(input);
  }
  async function decide(journey: Journey, child: Child, action: 'approve' | 'reject', text?: string) {
    const input = text ?? `I ${action} ${child === journey.children[0] ? 'alpha' : 'beta'} adding 77 and 3.`;
    const before = (await snapshot(journey)).intents.length;

    await submit(journey, input, {
      action,
      taskId: journey.taskId,
      baseTaskRevision: 1,
      approvalRequestId: child.approval.approvalRequestId,
      confirmation: input,
      reason: 'explicit_decision'
    });
    await reviewed(journey, before + 1);
  }
  async function reviewed(journey: Journey, minimum?: number) {
    await poll(() => snapshot(journey), value => (minimum === undefined || value.intents.length >= minimum)
      && value.delegations?.filter(record => record.runAdmitted === false).every(record =>
        ['completed', 'failed', 'superseded'].includes(String(record.status))) === true, 'canonical voice review completion');
  }
  async function waitForOffers(journey: Journey, acknowledged: boolean) {
    await poll(() => snapshot(journey), value => journey.children.every(child => {
      const offer = (value.delegations?.find(record => record.runId === journey.parentId && record.status === 'dispatched')
        ?.childApprovalOffers as Record<string, Json> | undefined)?.[String(child.approval.approvalRequestId)];
      if (!offer) return false;

      return value.contexts.some(context => context.sessionId === journey.sessionId
        && context.epoch === journey.peer.session.sessionIdentity!.epoch
        && context.commandId === offer.commandId && context.acknowledged === acknowledged)
        && offer.epoch === journey.peer.session.sessionIdentity!.epoch && offer.accepted === acknowledged;
    }),
      'both exact child readbacks in the current voice epoch');
  }
  function snapshot(journey: Journey) {
    return fixture.scriptedVoice({ operation: 'snapshot', sessionId: journey.sessionId });
  }
  async function assertFinished(journey: Journey, alpha: Child, beta: Child) {
    const parent = await poll(() => request(`/runs/${journey.parentId}`), terminal, 'parent and expected follow-up completion');

    assert.equal(parent.status, 'completed');
    assertCalculator(alpha, 'succeeded');
    assertCalculator(beta, 'skipped');
    assert.equal((await snapshot(journey)).calculatorExecutions.length - journey.calculatorBefore, 1,
      'Only alpha invokes the actual calculator handler, once; rejected beta never invokes it');
    const alphaHistory = (await request(`/subagents/${alpha.workerId}/runs`)).runs as Json[];
    const betaHistory = (await request(`/subagents/${beta.workerId}/runs`)).runs as Json[];

    assert.equal(alphaHistory.length, 2, 'The maintained provider reuses alpha for one normal follow-up');
    assert.equal(betaHistory.length, 1);
    assert(alphaHistory.some(run => run.id === alpha.runId));
    assert.equal(betaHistory[0].id, beta.runId);
    assert([...alphaHistory, ...betaHistory].every(run => run.parentRunId === journey.parentId && run.status === 'completed'));
    const result = JSON.stringify(await request(`/runs/${journey.parentId}/result`));

    assert(result.includes('80') && result.includes('tool_approval_rejected'));
    const submissions = (await snapshot(journey)).submissions.filter(item => journey.children.some(child => child.runId === item.runId));

    assert.deepEqual(submissions.map(item => [item.runId, item.action, item.committed]),
      [[alpha.runId, 'approve', true], [beta.runId, 'reject', true]]);
  }
  function assertPending(child: Child) {
    const row = query('SELECT status FROM run_approval_requests WHERE id = ?', String(child.approval.approvalRequestId))[0];

    assert.equal(row.status, 'pending');
  }
  function assertCalculator(child: Child, status: 'pending' | 'succeeded' | 'skipped') {
    const request = query('SELECT status, metadata FROM run_approval_requests WHERE id = ?', String(child.approval.approvalRequestId))[0];

    assert.equal(request.status, status === 'pending' ? 'pending' : status === 'succeeded' ? 'approved' : 'rejected');

    if (status !== 'pending') {
      const audit = (JSON.parse(String(request.metadata)) as Json).decisionAudit as Json;

      assert.equal(audit.source, 'realtime');
      assert.equal(audit.clientClass, 'gpt-live-voice');
    }

    const checkpoints = query('SELECT toolCalls FROM run_approval_checkpoints WHERE runId = ?', child.runId);
    const calls = checkpoints.flatMap(row => JSON.parse(String(row.toolCalls)) as Json[])
      .filter(call => call.toolName === 'approval_required_calculator');

    assert.equal(calls.length, 1, 'One retained canonical calculator call, without replay');
    assert.equal(calls[0].executionStatus, status);
    assert.equal(calls[0].approvalStatus, status === 'pending' ? 'pending' : status === 'succeeded' ? 'approved' : 'rejected');
  }
  function query(sql: string, id: string): Json[] {
    const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

    try {
      return (db.prepare(sql) as { all(value: string): Json[] }).all(id);
    } finally {
      db.close();
    }
  }
  async function request(route: string, body?: unknown): Promise<Json> {
    const result = await fixture.request(route, body);

    assert.equal(result.status, 200, `Disposable API ${route}: ${JSON.stringify(result.value)}`);

    return result.value;
  }
  function terminal(value: Json) {
    return ['completed', 'failed', 'cancelled'].includes(String(value.status));
  }
  async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string): Promise<T> {
    const deadline = Date.now() + 45_000;

    while (Date.now() < deadline) {
      const value = await read();

      if (ready(value)) return value;

      await delay(50);
    }

    assert.fail(`${label} deadline; ${fixture.diagnostics()}`);
  }
});
