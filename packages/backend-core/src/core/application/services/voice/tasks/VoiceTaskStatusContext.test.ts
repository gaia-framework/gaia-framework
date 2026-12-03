import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTaskStatusContext } from './VoiceTaskStatusContext.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { countLiveTextTokens, truncateLiveText } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveTextEncoding.js';
import type { VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';

// Real provider token counting checks that omissions never leave malformed state JSON.
describe('Current task status for Live result delivery', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const identity: VoiceIdentity = {
    sessionId: 'session',
    conversationId: 'conversation',
    userId: 'owner',
    epoch: 1,
    generation: 1
  };

  const record = (index: number): VoiceDelegationRecord => ({
    id: 'record-' + index,
    taskId: 'task-' + index,
    sessionId: 'session',
    epoch: 1,
    providerDelegationId: 'handoff-' + index,
    runId: 'run-' + index,
    offsetMs: 0,
    contextRevision: index,
    status: 'completed',
    runAdmitted: true,
    resultDelivered: false,
    acceptedInput: 'Read the harmless acceptance code for request ' + index
  });

  function fixture() {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    runs.getRun.callsFake(async id => ({
      id,
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'completed',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    }));
    const context = new VoiceTaskStatusContext(repository, runs, {
      instructions: '',
      taskInstructions: '',
      count: countLiveTextTokens,
      truncate: truncateLiveText
    });

    return { repository, runs, context };
  }

  it('does not add a status read for one task or tentative/unadmitted interpretations', async () => {
    const s = fixture();

    assert.equal(
      await s.context.build(identity, [record(1), { ...record(2), tentative: true }, { ...record(3), runAdmitted: false }]),
      undefined
    );
    sinon.assert.notCalled(s.runs.getRun);
  });

  it('bounds reads and preserves whole states with explicit omissions inside the context budget', async () => {
    const s = fixture();
    const records = Array.from({ length: 30 }, (_, index) => record(index));
    const content = (await s.context.build(identity, records))!.context;
    assert(countLiveTextTokens(content) <= 480);
    const parsed = JSON.parse(content);

    assert.equal(s.runs.getRun.callCount, 8);
    assert.equal(parsed.currentGaiaTasks.length + parsed.omittedTasks, 30);

    assert(parsed.currentGaiaTasks.every((task: { status: string; awaitingApproval: boolean }) => task.status === 'completed'
      && task.awaitingApproval === false));
  });

  it('keeps unavailable sibling state explicit instead of blocking a known result', async () => {
    const s = fixture();
    s.runs.getRun.withArgs('run-1').rejects(new Error('Read unavailable'));
    const parsed = JSON.parse((await s.context.build(identity, [record(1), record(2)]))!.context);
    const missing = parsed.currentGaiaTasks.find((task: { runId: string }) => task.runId === 'run-1');

    assert.equal(missing.status, 'unavailable');
    assert.equal(missing.awaitingApproval, undefined);
  });

  it('preserves independent approval and clarification holds and accepts a newer terminal snapshot', async () => {
    const s = fixture();
    const records = [record(1), record(2)];
    s.runs.getRun.callsFake(async id => ({
      id,
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_voice_context',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    }));
    s.repository.taskControl.withArgs('session', 'owner', 'task-1').resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task-1',
      taskRevision: 1,
      revision: 3,
      runId: 'run-1',
      state: 'active',
      reconcilesRunIds: [],
      holds: [{ id: 'hold', question: 'Which location?', evidenceId: 'source' }]
    });
    s.runs.getRunRecovery.withArgs('run-1', 'owner').resolves({
      runId: 'run-1',
      conversationId: 'conversation',
      status: 'running',
      latestSequence: 4,
      partialMessage: null,
      pendingApproval: {
        approvalRequestId: 'approval',
        checkpointId: 'checkpoint',
        summary: 'Read a code',
        status: 'pending',
        createdAt: new Date().toISOString(),
        gatedToolCalls: []
      }
    });
    s.runs.getRunRecovery.withArgs('run-2', 'owner').resolves({
      runId: 'run-2',
      conversationId: 'conversation',
      status: 'completed',
      latestSequence: 5,
      partialMessage: null
    });
    const parsed = JSON.parse((await s.context.build(identity, records))!.context);
    const first = parsed.currentGaiaTasks.find((task: { runId: string }) => task.runId === 'run-1');

    assert.equal(first.awaitingApproval, true);
    assert.equal(first.contextHold, true);

    const second = parsed.currentGaiaTasks.find((task: { runId: string }) => task.runId === 'run-2');

    assert.equal(second.status, 'completed');
    assert.equal(second.awaitingApproval, false);
    sinon.assert.notCalled(s.repository.setTaskHold);
  });

  it('does not present a replaced task version or a foreign Run as current work', async () => {
    const s = fixture();
    s.repository.taskControl.withArgs('session', 'owner', 'task-1').resolves({
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task-1',
      taskRevision: 2,
      revision: 3,
      runId: 'replacement-run',
      state: 'active',
      reconcilesRunIds: ['run-1']
    });
    s.runs.getRun.withArgs('run-2').resolves({
      id: 'run-2',
      userId: 'owner',
      conversationId: 'another-conversation',
      triggerMessageId: 'input',
      status: 'running',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    const parsed = JSON.parse((await s.context.build(identity, [record(1), record(2)]))!.context);

    assert.equal(parsed.currentGaiaTasks.find((task: { runId: string }) => task.runId === 'run-1').status, 'superseded');
    assert.equal(parsed.currentGaiaTasks.find((task: { runId: string }) => task.runId === 'run-2').status, 'unavailable');
  });

  for (const legacy of [false, true])
    it('does not announce finished work while a completed Run retains a context hold (legacy ' + legacy + ')', async () => {
      const s = fixture();
      const records = [record(1), record(2)];
      const hold = { id: 'hold', evidenceId: 'source', question: 'Which location?' };
      s.repository.taskControl.withArgs('session', 'owner', 'task-1').resolves({
        sessionId: 'session',
        userId: 'owner',
        taskId: 'task-1',
        taskRevision: 1,
        revision: 3,
        runId: 'run-1',
        state: 'active',
        reconcilesRunIds: [],
        ...(legacy ? { hold } : { holds: [hold] })
      });
      const snapshot = (await s.context.build(identity, records))!;

      assert.equal(snapshot.settledApprovalSummary, undefined);

      const state = JSON.parse(snapshot.context).currentGaiaTasks.find((item: { taskId: string }) => item.taskId === 'task-1');

      assert.equal(state.status, 'completed');
      assert.equal(state.awaitingApproval, false);
      assert.equal(state.contextHold, true);

      s.repository.taskControl.withArgs('session', 'owner', 'task-1').resolves({
        sessionId: 'session',
        userId: 'owner',
        taskId: 'task-1',
        taskRevision: 1,
        revision: 4,
        runId: 'run-1',
        state: 'active',
        reconcilesRunIds: [],
        holds: []
      });

      assert.match(
        (await s.context.build(identity, records))!.settledApprovalSummary!,
        /All accepted tasks in this call are finished/
      );
    });

  it('announces settled approvals only when every accepted task has known terminal authority', async () => {
    const s = fixture();
    const records = [record(1), record(2)];

    assert.match(
      (await s.context.build(identity, records))!.settledApprovalSummary!,
      /No accepted task is awaiting approval/
    );

    s.runs.getRun.withArgs('run-1').rejects(new Error('Unavailable'));

    assert.equal((await s.context.build(identity, records))!.settledApprovalSummary, undefined);

    s.runs.getRun.withArgs('run-1').resetBehavior();

    assert.equal(
      (await s.context.build(identity, Array.from({ length: 30 }, (_, index) => record(index))))!.settledApprovalSummary,
      undefined
    );
  });

});
