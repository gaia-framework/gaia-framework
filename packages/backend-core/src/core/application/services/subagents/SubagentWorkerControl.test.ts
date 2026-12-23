import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SubagentAppService } from './SubagentAppService.js';
import { KnexSubagentRepository } from '../../../infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunRepositoryImpl.js';
import type { Subagent } from '../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../domain/models/runs/Run.js';

describe('Subagent worker current-turn controls', () => {
  const now = new Date();
  const worker: Subagent = {
    id: 'worker',
    name: 'Authentication reviewer',
    userId: 'owner',
    parentRunId: 'parent',
    rootRunId: 'parent',
    conversationId: 'child-conversation',
    currentRunId: 'current',
    latestRunId: 'later',
    configuration: { model: 'model', tools: [], instructions: '' },
    lifecycle: 'open',
    revision: 1,
    createdAt: now,
    updatedAt: now
  };
  const parent: Run = {
    id: 'parent',
    userId: 'owner',
    conversationId: 'conversation',
    status: 'running',
    triggerMessageId: 'trigger',
    engineType: 'native',
    createdAt: now,
    updatedAt: now
  };
  function fixture(canonical = worker) {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => {
      const all = await workers.listAdmissions(input.userId, input.subagentId ?? 'worker', input.parentRunId);
      const items = input.pendingOnly ? all.filter(item => item.state !== 'settled') : all;

      return { items: items.slice(0, input.limit) };
    });
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'worker')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);

    workers.get.resolves(canonical);
    workers.listAdmissions.resolves([{ runId: 'current', state: 'running' }, { runId: 'later', state: 'pending' }] as never);
    runs.getById.withArgs('parent').resolves(parent);
    runs.getById.withArgs('current').resolves({ ...parent, id: 'current', subagentId: 'worker', conversationId: worker.conversationId });
    const admission = {
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub(),
      cancel: sinon.stub().callsFake(async () => {
        runs.getById.withArgs('current').resolves({ ...parent, id: 'current', subagentId: 'worker', status: 'cancelled' });
      })
    };
    const service = new SubagentAppService(workers, runs, null!, null!, admission, null!, null!, null!, null!, null!, null!);

    sinon.stub(service, 'publishState').resolves();

    return { service, workers, runs, admission };
  }

  it('advances the recovery cursor before publishing a team change without replaying history', async () => {
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    runs.getById.withArgs('parent').resolves(parent);
    const events = { getLatestSequence: sinon.stub().resolves(8), list: sinon.stub(), append: sinon.stub().resolves() };
    const sequence = { initialize: sinon.stub(), next: sinon.stub().resolves(9) };
    const bus = { publish: sinon.stub().resolves() };
    const projections = { applyEvent: sinon.stub().resolves() };
    const service = new SubagentAppService(
      null!, runs, null!, null!, null!, null!, events as never, sequence as never, bus as never,
      null!, null!, undefined, undefined, projections as never,
    );

    await service.publishTeamUpdate(parent.id, 3);

    sinon.assert.notCalled(events.list);
    sinon.assert.calledWith(sequence.initialize, parent.id, 8);
    sinon.assert.callOrder(events.append, projections.applyEvent, bus.publish);
    sinon.assert.calledWith(projections.applyEvent, parent, sinon.match({
      type: 'subagent.team.updated', sequence: 9, payload: { revision: 3 },
    }));
  });

  it('cancels exactly the inspected turn while leaving its worker and queued follow-up open', async () => {
    const f = fixture();
    const result = await f.service.stopCurrent('owner', 'worker', 'current');

    assert.equal(result.workerState, 'open');
    assert.equal(result.status, 'cancelled');
    assert.equal(result.cancellationRequested, true);
    sinon.assert.calledOnceWithExactly(f.admission.cancel, 'current', 'owner');
    sinon.assert.calledOnce(f.workers.settleRun);
    sinon.assert.notCalled(f.workers.close);
  });

  it('rejects an inspect/stop race without cancelling the replacement turn', async () => {
    const f = fixture();

    await assert.rejects(f.service.stopCurrent('owner', 'worker', 'old'), { code: 'subagent_current_run_changed' });
    sinon.assert.notCalled(f.admission.cancel);
  });

  it('stops the earliest queued turn before dispatch and refuses authority after parent cancellation', async () => {
    const f = fixture({ ...worker, currentRunId: undefined });

    await f.service.stopCurrent('owner', 'worker', 'current');
    sinon.assert.calledOnceWithExactly(f.admission.cancel, 'current', 'owner');
    f.admission.cancel.resetHistory();
    f.runs.getById.withArgs('parent').resolves({ ...parent, status: 'cancelled' });
    await assert.rejects(f.service.stopCurrent('owner', 'worker'));
    sinon.assert.notCalled(f.admission.cancel);
  });
});
