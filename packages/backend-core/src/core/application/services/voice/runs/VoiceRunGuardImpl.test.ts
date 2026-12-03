import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceRunGuardImpl } from './VoiceRunGuardImpl.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { RunExecutionSnapshotRepositoryImpl } from '../../../../infrastructure/persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';

describe('Voice Run context guard', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture(voice = true) {
    const snapshots = sandbox.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    const sessions = sandbox.createStubInstance(KnexVoiceSessionRepository);
    snapshots.getByRunId.resolves({
      runId: 'run', createdAt: new Date(), updatedAt: new Date(),
      input: { runId: 'run', userId: 'owner', conversationId: 'conversation', triggerMessageId: 'input',
        model: 'test/model', instructions: '', trimmedMessageHistory: [],
        ...(voice ? { voice: { sessionId: 'session', taskId: 'task', taskRevision: 2, contextRevision: 3 } } : {}) }
    });
    sessions.taskControl.resolves({ sessionId: 'session', userId: 'owner', taskId: 'task', taskRevision: 2,
      revision: 1, runId: 'run', state: 'active', reconcilesRunIds: [] });

    return { guard: new VoiceRunGuardImpl(snapshots, sessions), sessions };
  }

  it('leaves ordinary text Runs unchanged', async () => {
    const f = fixture(false);
    await f.guard.assertCurrent('run', 'owner');
    sinon.assert.notCalled(f.sessions.taskControl);
  });

  it('allows accepted current work independently of the ended audio session', async () => {
    const f = fixture();
    await f.guard.assertCurrent('run', 'owner');
    sinon.assert.calledOnceWithExactly(f.sessions.taskControl, 'session', 'owner', 'task');
    sinon.assert.notCalled(f.sessions.find);
  });

  it('rejects obsolete task revisions and held arguments before tool execution', async () => {
    const f = fixture();
    const current = (await f.sessions.taskControl('session', 'owner', 'task'))!;
    f.sessions.taskControl.resolves({ ...current, taskRevision: 3 });
    await assert.rejects(f.guard.assertCurrent('run', 'owner'), /no longer current/);

    f.sessions.taskControl.resolves({ ...current, hold: { id: 'hold', evidenceId: 'correction', question: 'Which city?' } });
    await assert.rejects(f.guard.assertCurrent('run', 'owner'), /Which city/);
  });

  it('checks cancellation before reading task authority', async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort(new Error('Test cancellation'));

    await assert.rejects(f.guard.assertCurrent('run', 'owner', { signal: controller.signal }), /Test cancellation/);
    sinon.assert.notCalled(f.sessions.taskControl);
  });
});
