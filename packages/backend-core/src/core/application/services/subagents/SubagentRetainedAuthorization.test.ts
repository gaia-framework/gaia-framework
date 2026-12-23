import { getBundledSubagentPromptTemplates } from '../../../infrastructure/prompts/GaiaPromptTemplateLoader.js';
import { SubagentBudgetAdmissionSuspended } from '../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { SubagentAppService } from './SubagentAppService.js';
import { SubagentPolicyResolver } from '../../policies/subagents/SubagentPolicyResolver.js';
import { KnexSubagentRepository } from '../../../infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunRepositoryImpl.js';
import { RunExecutionSnapshotRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunExecutionSnapshotRepositoryImpl.js';
import { AssistantServiceImpl } from '../../../domain/services/assistants/AssistantServiceImpl.js';
import { InMemoryRunEventSequenceGenerator } from '../../../infrastructure/events/run-events/InMemoryRunEventSequenceGenerator.js';
import type { Subagent } from '../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';

const now = new Date();
const parent: Run = { id: 'current-parent', userId: 'owner', conversationId: 'conversation', status: 'running',
  triggerMessageId: 'trigger', engineType: 'native', createdAt: now, updatedAt: now };
const worker: Subagent = { id: 'worker', name: 'Authentication reviewer', userId: 'owner', parentRunId: 'origin', rootRunId: 'origin',
  parentConversationId: 'conversation', conversationId: 'child-conversation', configuration: {
    model: 'old/model', tools: [{ name: 'write' }], instructions: 'Origin defaults' },
  lifecycle: 'open', revision: 1, createdAt: now, updatedAt: now };

describe('Retained subagent application authority', () => {
  function fixture(canonical = worker) {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => {
      const all = await workers.listAdmissions(input.userId, input.subagentId ?? 'worker', input.parentRunId);
      const items = input.pendingOnly ? all.filter(item => item.state !== 'settled') : all;

      return { items: items.slice(0, input.limit) };
    });
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'worker')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    const snapshots = sinon.createStubInstance(RunExecutionSnapshotRepositoryImpl);
    const assistants = sinon.createStubInstance(AssistantServiceImpl);
    const config = sinon.createStubInstance(ConfigService);
    const events = { list: sinon.stub().resolves([]), append: sinon.stub().resolves() };
    const bus = { publish: sinon.stub().resolves() };
    const policy = new SubagentPolicyResolver(config, () => ({ names: () => new Set(['read']), resolveFunctions: names => new Set(names) }), getBundledSubagentPromptTemplates());
    const metrics = { incrementCounter: sinon.stub() };

    workers.get.resolves(canonical);
    workers.listAdmissions.resolves([]);
    runs.getById.callsFake(async id => ({ ...parent, id, status: id === 'origin' ? 'completed' : 'running' }));
    snapshots.getByRunId.resolves({
      runId: parent.id,
      createdAt: now,
      updatedAt: now,
      input: {
        runId: parent.id,
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'trigger',
        model: 'current/model',
        subagentCoordination: true,
        instructions: 'Current assignment',
        tools: [{ name: 'read' }],
        delegationTools: [{ name: 'read' }],
        trimmedMessageHistory: [],
      }
    });
    workers.admit.callsFake(async input => ({
      subagent: canonical,
      replayed: false,
      admission: { ...input, sequence: 2, state: 'queued', createdAt: now, updatedAt: now }
    }));
    const admission = {
      prepare: sinon.stub(),
      dispatch: sinon.stub(),
      reject: sinon.stub(),
      cancel: sinon.stub().resolves()
    };
    const service = new SubagentAppService(workers, runs, snapshots, assistants, admission, config,
      events as unknown as RunEventRepository, new InMemoryRunEventSequenceGenerator(), bus as unknown as RunEventBus,
      policy, metrics as unknown as MetricsService);

    return { service, workers, runs, snapshots, assistants, config, events, admission };
  }

  it('marks a rolled-back assignment budget rejection as safe pre-admission suspension only', async () => {
    const f = fixture();

    f.workers.admit.rejects(new SubagentStateError('budget_exhausted'));
    await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Same assignment' }], 'same-key', parent.id), SubagentBudgetAdmissionSuspended);
    sinon.assert.notCalled(f.events.append);
    f.workers.admit.callsFake(async input => ({
      subagent: worker,
      replayed: false,
      admission: { ...input, sequence: 2, state: 'queued', createdAt: now, updatedAt: now }
    }));
    await f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Same assignment' }], 'same-key', parent.id);
    assert.equal(f.workers.admit.firstCall.args[0].idempotencyKey, f.workers.admit.secondCall.args[0].idempotencyKey);
    assert.deepEqual(f.workers.admit.firstCall.args[0].content, f.workers.admit.secondCall.args[0].content);
  });

  it('authorizes a new assignment from the current parent and emits its event to that parent without reviving the origin', async () => {
    const f = fixture();

    await f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Follow-up' }], 'key', parent.id);
    const admitted = f.workers.admit.firstCall.args[0];

    assert.equal(admitted.parentRunId, parent.id);
    assert.equal(admitted.rootRunId, parent.id);
    assert.deepEqual(admitted.configuration?.tools, [{ name: 'read' }]);
    assert.equal(admitted.configuration?.model, 'current/model');
    assert.equal(f.events.append.firstCall.args[0].runId, parent.id);
    sinon.assert.neverCalledWith(f.runs.getById, 'origin');
    assert.equal(worker.configuration.model, 'old/model');
  });

  it('inherits the parent scope for retained work and refuses reuse across project boundaries', async () => {
    const strict = { version: 1, projectId: 'project-a', mode: 'project-only' } as const;
    const f = fixture({ ...worker, configuration: { ...worker.configuration, contextScope: strict } });
    const snapshot = (await f.snapshots.getByRunId(parent.id))!;
    f.snapshots.getByRunId.resolves({ ...snapshot, input: { ...snapshot.input, contextScope: strict } });

    await f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Scoped follow-up' }], 'scoped-key', parent.id);
    assert.deepEqual(f.workers.admit.firstCall.args[0].configuration?.contextScope, strict);

    for (const contextScope of [undefined, { ...strict, projectId: 'project-b' }]) {
      f.workers.admit.resetHistory();
      f.snapshots.getByRunId.resolves({ ...snapshot, input: { ...snapshot.input, contextScope } });

      await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Wrong scope' }], 'other-key', parent.id), /different context scope/);
      sinon.assert.notCalled(f.workers.admit);
    }
  });

  for (const setting of ['runs.subagents.enabled', 'tools.capabilities.subagents.enabled']) {
    it(`blocks new spawn and follow-up admissions when ${setting} is disabled`, async () => {
      const f = fixture();

      f.config.getOptional.withArgs(setting).returns(false);
      await assert.rejects(f.service.spawn('owner', parent.id, { name: 'Reviewer', task: 'Review' }, 'new-spawn'), { code: 'delegation_disabled' });
      await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'New task' }], 'new-follow-up', parent.id), { code: 'delegation_disabled' });
      sinon.assert.notCalled(f.workers.create);
      sinon.assert.notCalled(f.workers.admit);
    });
  }

  it('requires a current delegated parent, a matching owned conversation and fresh specialist permission', async () => {
    const f = fixture({ ...worker, assistantId: 'specialist' });

    f.assistants.getAssistantForUser.resolves(null);
    await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Task' }], 'key', parent.id), { code: 'assistant_not_found' });
    f.snapshots.getByRunId.resolves(null);
    await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Task' }], 'key', parent.id), { code: 'delegation_disabled' });
    f.runs.getById.resolves({ ...parent, conversationId: 'other-conversation' });
    await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Task' }], 'key', parent.id), { code: 'subagent_not_found' });
    f.runs.getById.resolves({ ...parent, status: 'completed' });
    await assert.rejects(f.service.createRun('owner', 'worker', [{ type: 'text', text: 'Task' }], 'key', parent.id), { code: 'parent_run_closed' });
    sinon.assert.notCalled(f.workers.admit);
  });

  for (const operation of ['stop', 'close'] as const) {
    it('routes a reused worker ' + operation + ' event to the current assignment', async () => {
      const active = { ...worker, currentRunId: 'new-child', latestRunId: 'new-child' };
      const f = fixture(active);
      f.workers.close.resolves({ ...active, lifecycle: 'closing' });
      f.workers.listAdmissions.resolves([{
        runId: 'new-child', subagentId: worker.id, userId: 'owner', parentRunId: parent.id, rootRunId: parent.id,
        sequence: 2, content: [], idempotencyKey: 'call', requestHash: 'hash', state: 'running', createdAt: now, updatedAt: now,
      }]);
      f.runs.getById.withArgs('new-child').resolves({ ...parent, id: 'new-child', parentRunId: parent.id, subagentId: worker.id });

      if (operation === 'stop') await f.service.stopCurrent('owner', worker.id);
      else await f.service.close('owner', worker.id);

      assert.equal(f.events.append.firstCall.args[0].runId, parent.id);
    });
  }

  it('cancels only assignments owned by the stopping parent and leaves retained workers open', async () => {
    const f = fixture();

    f.workers.list.resolves({ items: [worker] });
    f.workers.listAdmissions.withArgs('owner', 'worker', parent.id).resolves([{
      runId: 'owned-child',
      subagentId: 'worker',
      userId: 'owner',
      parentRunId: parent.id,
      rootRunId: parent.id,
      sequence: 2,
      content: [],
      idempotencyKey: 'key',
      requestHash: 'hash',
      state: 'running',
      createdAt: now,
      updatedAt: now,
    }]);
    f.runs.getById.withArgs('owned-child').resolves({ ...parent, id: 'owned-child', parentRunId: parent.id, subagentId: 'worker', status: 'cancelled' });
    await f.service.cancelAssignments('owner', parent.id);
    sinon.assert.calledOnceWithExactly(f.admission.cancel, 'owned-child', 'owner');
    sinon.assert.calledWithMatch(f.workers.listAdmissionPage, { userId: 'owner', parentRunId: parent.id, pendingOnly: true });
    sinon.assert.notCalled(f.workers.close);
    assert.equal(f.events.append.firstCall.args[0].runId, parent.id);
  });
});
