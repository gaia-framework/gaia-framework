import { InMemoryRunEventSequenceGenerator } from '../../../infrastructure/events/run-events/InMemoryRunEventSequenceGenerator.js';
import type { RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SubagentAppService } from './SubagentAppService.js';
import { SubagentActivityReader } from './SubagentActivityReader.js';
import { subagentSummary } from './SubagentPreview.js';
import { SubagentProgressService } from './SubagentProgressService.js';
import { KnexSubagentRepository } from '../../../infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../../infrastructure/persistence/repositories/runs/RunRepositoryImpl.js';
import type { Subagent, SubagentAdmission, SubagentConfiguration } from '../../../domain/models/subagents/Subagent.js';
import type { Run } from '../../../domain/models/runs/Run.js';

const initial = new Date('2026-10-21T12:00:00Z');
const activityAt = new Date(initial.getTime() + 10_000);
const reportAt = new Date(initial.getTime() + 20_000);
const originConfiguration: SubagentConfiguration = { model: 'origin/model', tools: [], instructions: 'Origin instructions' };
const currentConfiguration: SubagentConfiguration = { model: 'current/model', tools: [{ name: 'read' }], instructions: 'Current authorized instructions' };
const futureConfiguration: SubagentConfiguration = { model: 'future/model', tools: [], instructions: 'Queued instructions' };
const worker: Subagent = { id: 'worker', name: 'Authentication reviewer', userId: 'owner', parentRunId: 'origin-parent', rootRunId: 'origin-parent',
  parentConversationId: 'parent-conversation', conversationId: 'worker-conversation', configuration: originConfiguration,
  currentRunId: 'active-child', latestRunId: 'queued-child', lifecycle: 'open', revision: 4, createdAt: initial, updatedAt: reportAt };
const parent: Run = { id: 'current-parent', userId: 'owner', conversationId: 'parent-conversation', triggerMessageId: 'trigger',
  status: 'running', engineType: 'native', createdAt: initial, updatedAt: reportAt };

describe('Retained worker presentation', () => {
  function fixture(canonical = worker) {
    const workers = sinon.createStubInstance(KnexSubagentRepository);

    workers.listAdmissionPage.callsFake(async input => {
      const all = await workers.listAdmissions(input.userId, input.subagentId ?? 'worker', input.parentRunId);
      const items = input.pendingOnly ? all.filter(item => item.state !== 'settled') : all;

      return { items: items.slice(0, input.limit) };
    });
    workers.getAdmission.callsFake(async (userId, runId) => (await workers.listAdmissions(userId, 'worker')).find(item => item.runId === runId));
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    const activity = sinon.createStubInstance(SubagentActivityReader);
    const progress = sinon.createStubInstance(SubagentProgressService);
    const admission = (runId: string, sequence: number, configuration: SubagentConfiguration | undefined, state: SubagentAdmission['state']): SubagentAdmission => ({
      runId,
      subagentId: 'worker',
      userId: 'owner',
      parentRunId: sequence === 1 ? 'origin-parent' : 'current-parent',
      rootRunId: sequence === 1 ? 'origin-parent' : 'current-parent',
      configuration,
      sequence,
      state,
      content: [{
        type: 'text',
        text: sequence === 1 ? 'The immutable original assignment' : `Assignment ${sequence}`
      }],
      idempotencyKey: runId,
      requestHash: runId,
      createdAt: initial,
      updatedAt: reportAt,
    });

    workers.get.withArgs('owner', 'worker').resolves(canonical);
    workers.list.resolves({ items: [canonical] });
    workers.listAdmissions.resolves([admission('origin-child', 1, originConfiguration, 'settled'),
    admission('active-child', 2, currentConfiguration, 'running'), admission('queued-child', 3, futureConfiguration, 'queued')]);
    runs.getById.callsFake(async id => ({
      ...parent,
      id,
      subagentId: id.endsWith('child') ? 'worker' : undefined,
      conversationId: id.endsWith('child') ? 'worker-conversation' : parent.conversationId,
      status: id === 'queued-child' ? 'queued' : 'running'
    }));
    const visible = {
      messages: [],
      truncated: false,
      conversationRef: '/conversations/worker-conversation/messages',
      runHistoryRef: '/subagents/worker/runs',
      latestUpdate: { text: 'Earlier visible work', at: activityAt }
    };

    activity.read.resolves(visible);
    const report = {
      id: 'report',
      subagentId: 'worker',
      childRunId: 'active-child',
      parentRunId: 'current-parent',
      sequence: 1,
      message: 'A current report. '.repeat(30),
      createdAt: reportAt
    };

    progress.list.resolves([report]);
    const events = { list: sinon.stub().resolves([]), append: sinon.stub().resolves() };
    const bus = { publish: sinon.stub().resolves() };
    const service = new SubagentAppService(workers, runs, null!, null!, null!, null!, events as unknown as RunEventRepository,
      new InMemoryRunEventSequenceGenerator(), bus as unknown as RunEventBus, null!, null!, activity, progress);

    return { events, bus, service, workers, runs, activity, progress, visible, report, admission };
  }

  it('presents the executing admission configuration and newest report consistently in detail, list and inspection without mutating origin identity', async () => {
    const f = fixture();
    const detail = await f.service.get('owner', 'worker');
    const listed = (await f.service.list('owner', 'current-parent')).subagents[0];
    const inspected = await f.service.inspect('owner', 'worker', { limit: 2, beforeSequence: 12 });

    for (const view of [detail, listed, inspected.subagent]) {
      assert.equal(view.model, currentConfiguration.model);
      assert.equal(view.instructions, currentConfiguration.instructions);
      assert.equal(view.parentRunId, 'origin-parent');
      assert.equal(view.rootRunId, 'origin-parent');
      assert.equal(view.currentRunId, 'active-child');
      assert.equal(view.latestRunId, 'queued-child');
      assert.equal(view.latestUpdate, f.report.message.slice(0, 237) + '...');
      assert.equal(view.lastActivityAt, reportAt);
    }

    assert.equal(detail.name, 'Authentication reviewer');
    assert.equal(detail.assignment, 'The immutable original assignment');
    assert.equal(detail.task, 'Assignment 2');
    assert.deepEqual(detail.reports, [f.report]);
    assert.deepEqual(inspected.subagent.reports, [f.report]);
    assert.deepEqual(inspected.activity, f.visible);
    assert.equal('assignment' in listed, false);
    assert.equal('reports' in listed, false);
    sinon.assert.calledWithExactly(f.progress.list, 'owner', 'worker', 1);
    sinon.assert.calledWithExactly(f.progress.list, 'owner', 'worker', 64);
    sinon.assert.calledWithExactly(f.activity.read, worker, { limit: 2, beforeSequence: 12 });
    assert.deepEqual(worker.configuration, originConfiguration);
    assert.equal(worker.parentRunId, 'origin-parent');
  });

  it('separates a short heading from its explanation when flattening a specialist update', () => {
    assert.equal(subagentSummary('39\n\n12 + 27 = 39'), '39 · 12 + 27 = 39');
    assert.equal(subagentSummary('Total:\r\n39'), 'Total: 39');
  });

  it('marks shortened assignment previews without splitting an emoji', async () => {
    const f = fixture();
    const active = f.admission('active-child', 2, currentConfiguration, 'running');
    active.content = [{ type: 'text', text: 'a'.repeat(236) + '📷 review' }];
    f.workers.getAdmission.resolves(active);

    const detail = await f.service.get('owner', 'worker');
    assert.equal(detail.task, 'a'.repeat(236) + '...');
  });

  it('publishes current assignment metadata and the latest report to the active parent event stream', async () => {
    const f = fixture();

    await f.service.publishState(worker, 'current-parent');
    const event = f.events.append.firstCall.args[0];

    assert.equal(event.runId, 'current-parent');
    assert.equal(event.payload.subagent.model, currentConfiguration.model);
    assert.equal(event.payload.subagent.instructions, currentConfiguration.instructions);
    assert.equal(event.payload.subagent.parentRunId, 'origin-parent');
    assert.equal(event.payload.subagent.latestUpdate, f.report.message.slice(0, 237) + '...');
    assert.equal('reports' in event.payload.subagent, false);
    sinon.assert.calledOnceWithExactly(f.bus.publish, event);
  });

  it('presents the latest admission when idle and keeps newer canonical activity ahead of an older report', async () => {
    const f = fixture({ ...worker, currentRunId: undefined });

    f.activity.read.resolves({
      ...f.visible,
      latestUpdate: { text: 'Completed canonical answer', at: new Date(reportAt.getTime() + 1000) }
    });
    const detail = await f.service.get('owner', 'worker');

    assert.equal(detail.model, futureConfiguration.model);
    assert.equal(detail.instructions, futureConfiguration.instructions);
    assert.equal(detail.latestUpdate, 'Completed canonical answer');
    assert.equal(detail.lastActivityAt.getTime(), reportAt.getTime() + 1000);
    assert.deepEqual(detail.reports, [f.report]);
  });

  it('falls back to origin configuration for legacy admissions and denies foreign owners before reading reports', async () => {
    const f = fixture({ ...worker, currentRunId: undefined, latestRunId: 'origin-child' });

    f.workers.listAdmissions.resolves([f.admission('origin-child', 1, undefined, 'settled')]);
    f.progress.list.resolves([]);
    const detail = await f.service.get('owner', 'worker');

    assert.equal(detail.model, originConfiguration.model);
    assert.equal(detail.instructions, originConfiguration.instructions);
    assert.deepEqual(detail.reports, []);
    f.progress.list.resetHistory();
    f.activity.read.resetHistory();
    await assert.rejects(f.service.get('foreign-owner', 'worker'), { code: 'subagent_not_found' });
    await assert.rejects(f.service.inspect('foreign-owner', 'worker'), { code: 'subagent_not_found' });
    sinon.assert.notCalled(f.progress.list);
    sinon.assert.notCalled(f.activity.read);
  });
});
