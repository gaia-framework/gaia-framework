import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceTaskApprovalTargets } from './VoiceTaskApprovalTargets.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { KnexSubagentRepository } from '../../../../infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunAppServiceImpl } from '../../runs/RunAppServiceImpl.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceDelegationSession } from './VoiceDelegationSession.js';
import type { Subagent, SubagentAdmission } from '../../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../../domain/models/runs/Run.js';

describe('Voice child approval assignment projection', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const workers = sandbox.createStubInstance(KnexSubagentRepository);
    const runs = sandbox.createStubInstance(RunAppServiceImpl);
    const session: VoiceDelegationSession = {
      identity: {
        sessionId: 'session',
        userId: 'owner',
        conversationId: 'conversation',
        epoch: 2,
        generation: 2,
        supportsSubagents: true
      },
      contextRevision: 5,
      entries: () => [],
      context() { },
      emit() { }
    };
    const parent: VoiceDelegationRecord = {
      id: 'task',
      taskId: 'task',
      taskRevision: 2,
      sessionId: 'session',
      epoch: 1,
      providerDelegationId: 'parent',
      offsetMs: 0,
      contextRevision: 1,
      status: 'dispatched',
      runId: 'parent',
      runAdmitted: true,
      resultDelivered: false
    };
    const parentRun: Run = {
      id: 'parent',
      userId: 'owner',
      conversationId: 'conversation',
      triggerMessageId: 'input',
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineType: 'native',
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const child: Run = {
      ...parentRun,
      id: 'child',
      conversationId: 'child-conversation',
      parentRunId: 'parent',
      rootRunId: 'parent',
      subagentId: 'worker',
      statusDetail: 'waiting_for_approval'
    };
    const admission: SubagentAdmission = {
      runId: 'child',
      userId: 'owner',
      subagentId: 'worker',
      parentRunId: 'parent',
      rootRunId: 'parent',
      sequence: 7,
      content: [],
      idempotencyKey: 'assignment',
      requestHash: 'request-hash',
      state: 'running',
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const worker: Subagent = {
      id: 'worker',
      userId: 'owner',
      name: 'Calculator',
      parentRunId: 'historical-origin',
      rootRunId: 'historical-origin',
      conversationId: 'child-conversation',
      currentRunId: 'child',
      lifecycle: 'open',
      revision: 7,
      configuration: { model: 'fixture', tools: [], instructions: '' },
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const control = {
      sessionId: 'session',
      userId: 'owner',
      taskId: 'task',
      taskRevision: 2,
      revision: 1,
      runId: 'parent',
      state: 'active' as const,
      reconcilesRunIds: []
    };

    repository.taskControl.callsFake(async () => control);
    repository.delegations.callsFake(async () => [structuredClone(parent)]);
    workers.listAdmissionPage.resolves({ items: [admission] });
    workers.getAdmission.callsFake(async () => admission);
    workers.get.callsFake(async () => worker);
    runs.getRun.callsFake(async id => id === 'parent' ? parentRun : child);
    runs.getPendingRunApproval.resolves({
      approvalRequestId: 'approval',
      checkpointId: 'checkpoint',
      status: 'pending',
      summary: 'Multiply',
      createdAt: new Date().toISOString(),
      gatedToolCalls: [{ providerCallId: 'call', toolName: 'calculator', toolArgumentsHash: 'hash', summary: 'Multiply' }]
    });

    return {
      service: new VoiceTaskApprovalTargets(repository, runs, workers),
      repository,
      workers,
      runs,
      session,
      parent,
      parentRun,
      child,
      admission,
      worker,
      control
    };
  }

  it('projects exact current assignment while ignoring the retained worker origin', async () => {
    const f = fixture(), result = await f.service.children(f.session, f.parent);

    assert.equal(result.omitted, false);
    assert.equal(result.approvals.length, 1);
    assert.deepEqual(result.approvals[0].target, {
      runId: 'child',
      parentRunId: 'parent',
      rootRunId: 'parent',
      subagentId: 'worker',
      conversationId: 'child-conversation',
      admissionSequence: 7
    });
    assert.equal(result.approvals[0].approval.approvalRequestId, 'approval');
    sinon.assert.calledWithExactly(f.workers.listAdmissionPage, { userId: 'owner', parentRunId: 'parent', pendingOnly: true, limit: 100 });
  });

  for (const change of ['capability', 'parent-cancel', 'parent-owner', 'parent-conversation', 'not-admitted', 'task-revision',
    'admission-parent', 'admission-root', 'admission-owner', 'admission-state', 'worker-current', 'worker-closed', 'worker-owner',
    'worker-conversation', 'child-owner', 'child-root', 'child-parent', 'child-worker', 'child-cancel', 'child-terminal', 'request-decided'] as const)
    it(`excludes unavailable or stale authority (${change})`, async () => {
      const f = fixture();

      if (change === 'capability') f.session.identity.supportsSubagents = false;

      if (change === 'parent-cancel') f.parentRun.cancelRequestedAt = new Date();

      if (change === 'parent-owner') f.parentRun.userId = 'foreign';

      if (change === 'parent-conversation') f.parentRun.conversationId = 'foreign';

      if (change === 'not-admitted') f.parent.runAdmitted = false;

      if (change === 'task-revision') f.control.taskRevision = 3;

      if (change === 'admission-parent') f.admission.parentRunId = 'other';

      if (change === 'admission-root') f.admission.rootRunId = 'other';

      if (change === 'admission-owner') f.admission.userId = 'foreign';

      if (change === 'admission-state') f.admission.state = 'queued';

      if (change === 'worker-current') f.worker.currentRunId = 'newer-assignment';

      if (change === 'worker-closed') f.worker.lifecycle = 'closed';

      if (change === 'worker-owner') f.worker.userId = 'foreign';

      if (change === 'worker-conversation') f.worker.conversationId = 'foreign';

      if (change === 'child-owner') f.child.userId = 'foreign';

      if (change === 'child-root') f.child.rootRunId = 'other';

      if (change === 'child-parent') f.child.parentRunId = 'other';

      if (change === 'child-worker') f.child.subagentId = 'other';

      if (change === 'child-cancel') f.child.cancelRequestedAt = new Date();

      if (change === 'child-terminal') f.child.status = 'completed';

      if (change === 'request-decided') f.runs.getPendingRunApproval.resolves(null);

      assert.deepEqual((await f.service.children(f.session, f.parent)).approvals, []);
    });

  it('does not query queued backlog children and continues canonical pagination', async () => {
    const f = fixture();

    f.workers.listAdmissionPage.onFirstCall().resolves({ items: [{ ...f.admission, runId: 'queued', state: 'queued' }], nextCursor: 'queued' });
    f.workers.listAdmissionPage.onSecondCall().resolves({ items: [f.admission] });
    assert.equal((await f.service.children(f.session, f.parent)).approvals.length, 1);
    sinon.assert.calledOnceWithExactly(f.workers.getAdmission, 'owner', 'child');
    assert.equal(f.workers.listAdmissionPage.secondCall.args[0].cursor, 'queued');
  });

  it('reports unknown omissions when the explicit scan bound is reached', async () => {
    const f = fixture();

    f.workers.listAdmissionPage.callsFake(async input => ({ items: [], nextCursor: (input.cursor ?? '') + 'next' }));
    assert.deepEqual(await f.service.children(f.session, f.parent), { approvals: [], omitted: true });
    assert.equal(f.workers.listAdmissionPage.callCount, 4);
    sinon.assert.notCalled(f.workers.getAdmission);
  });

  it('rejects changed assignment identity after a captured review', async () => {
    const f = fixture(), captured = (await f.service.children(f.session, f.parent)).approvals[0];

    f.admission.sequence++;
    assert.equal(await f.service.refresh(f.session, f.parent, captured), undefined);
  });

  it('does not treat a parent clarification hold as permission to dispatch a child decision', async () => {
    const f = fixture();

    Object.assign(f.control, { hold: { id: 'hold', evidenceId: 'question', question: 'Which worker?' } });
    assert.equal(await f.service.currentParent(f.session, f.parent, true), false);
    assert.equal(await f.service.currentParent(f.session, f.parent), true);
  });

  for (const change of ['none', 'parent-completed', 'parent-cancel', 'control-run', 'control-revision', 'control-state', 'parent-record',
    'child-decided', 'child-request', 'child-checkpoint', 'child-arguments', 'worker-assignment', 'admission-sequence', 'own-decided'] as const)
    it(`refreshes canonical selection candidates while the input revision stays unchanged (${change})`, async () => {
      const f = fixture();
      const child = (await f.service.children(f.session, f.parent)).approvals[0];
      const own = { ...structuredClone(child.approval), approvalRequestId: 'own', checkpointId: 'own-checkpoint' };

      f.runs.getPendingRunApproval.withArgs('parent', 'owner').resolves(own);
      const captured = { pendingApproval: structuredClone(own), childPendingApprovals: [structuredClone(child)] };
      const revision = f.session.contextRevision;

      if (change === 'parent-completed') f.parentRun.status = 'completed';

      if (change === 'parent-cancel') f.parentRun.cancelRequestedAt = new Date();

      if (change === 'control-run') f.control.runId = 'replacement';

      if (change === 'control-revision') f.control.taskRevision++;

      if (change === 'control-state') Object.assign(f.control, { state: 'cancelled' });

      if (change === 'parent-record') f.repository.delegations.resolves([{ ...f.parent, runId: 'replacement' }]);

      if (change === 'child-decided') f.runs.getPendingRunApproval.withArgs('child', 'owner').resolves(null);

      if (change === 'child-request') f.runs.getPendingRunApproval.withArgs('child', 'owner').resolves({ ...child.approval, approvalRequestId: 'replacement' });

      if (change === 'child-checkpoint') f.runs.getPendingRunApproval.withArgs('child', 'owner').resolves({ ...child.approval, checkpointId: 'replacement' });

      if (change === 'child-arguments') f.runs.getPendingRunApproval.withArgs('child', 'owner').resolves({
        ...child.approval,
        gatedToolCalls: [{ ...child.approval.gatedToolCalls[0], toolArgumentsHash: 'replacement' }]
      });

      if (change === 'worker-assignment') f.worker.currentRunId = 'replacement';

      if (change === 'admission-sequence') f.admission.sequence++;

      if (change === 'own-decided') f.runs.getPendingRunApproval.withArgs('parent', 'owner').resolves(null);

      assert.equal(await f.service.selectionCurrent(f.session, f.parent, captured), change === 'none');
      assert.equal(f.session.contextRevision, revision);
      sinon.assert.notCalled(f.repository.updateDelegation);
      sinon.assert.notCalled(f.repository.setTaskHold);
      sinon.assert.notCalled(f.runs.approveRunApproval);
      sinon.assert.notCalled(f.runs.rejectRunApproval);
    });

  it('retains independent holds while refreshing selection and catches a control change during the final candidate read', async () => {
    const f = fixture();
    const holds = [{ id: 'independent', evidenceId: 'earlier', question: 'Which inputs?' }];

    Object.assign(f.control, { holds });
    const child = (await f.service.children(f.session, f.parent)).approvals[0];
    const own = { ...structuredClone(child.approval), approvalRequestId: 'own', checkpointId: 'own-checkpoint' };

    f.runs.getPendingRunApproval.withArgs('parent', 'owner').resolves(own);
    const captured = { pendingApproval: own, childPendingApprovals: [child] };

    assert.equal(await f.service.selectionCurrent(f.session, f.parent, captured), true);
    f.runs.getPendingRunApproval.withArgs('child', 'owner').callsFake(async () => {
      f.control.taskRevision++;

      return child.approval;
    });
    assert.equal(await f.service.selectionCurrent(f.session, f.parent, captured), false);
    assert.deepEqual((await f.repository.taskControl('session', 'owner', 'task'))?.holds, holds);
    sinon.assert.notCalled(f.repository.setTaskHold);
  });
});
