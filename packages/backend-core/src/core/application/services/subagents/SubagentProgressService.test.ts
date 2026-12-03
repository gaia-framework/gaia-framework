import 'reflect-metadata';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { SubagentProgressService } from './SubagentProgressService.js';
import type { SubagentProgressRepository } from '../../../domain/ports/repositories/subagents/SubagentProgressRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunEvent } from '../../../domain/models/runs/RunEvent.js';
import type { RunEventRepository } from '../../../domain/ports/repositories/runs/RunEventRepository.js';
import type { RunEventSequenceGenerator } from '../../../domain/services/runs/RunEventSequenceGenerator.js';
import type { RunEventBus } from '../../../domain/services/runs/RunEventBus.js';
import type { RunRecoveryProjectionService } from '../../../domain/services/runs/RunRecoveryProjectionService.js';
import type { ConfigService } from '@gaia-framework/config';

describe('Subagent progress publication and recovery', () => {
  function setup(options: { failAfterAppend?: boolean } = {}) {
    const report = { id: '00000000-0000-4000-8000-000000000001', subagentId: 'worker', childRunId: 'child',
      parentRunId: 'current-parent', sequence: 1, message: 'A meaningful milestone', createdAt: new Date() };
    const repository = { append: sinon.stub().resolves(report), markPublished: sinon.stub().resolves(),
      listUnpublished: sinon.stub().resolves([{ userId: 'owner', report }]) };
    const saved: RunEvent[] = [];
    const events = { list: async () => saved, append: async (event: RunEvent) => {
      // PostgreSQL JSONB does not preserve insertion order, including nested report keys.
      const payload = JSON.parse(JSON.stringify(event.payload, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().reverse().map(key => [key, value[key]])) : value));
      saved.push({ ...event, payload });
      if (options.failAfterAppend) throw new Error('Write acknowledgement lost');
    } };
    const bus = { publish: sinon.stub().resolves() };
    const run = { id: 'current-parent', userId: 'owner', status: 'running' };
    const runs = { getById: async () => run };
    const projection = { applyEvent: sinon.stub().resolves() };
    let sequence = 0;
    const service = new SubagentProgressService(repository as unknown as SubagentProgressRepository,
      runs as unknown as RunRepository, events as unknown as RunEventRepository,
      { initialize: async () => {}, next: async () => ++sequence } as unknown as RunEventSequenceGenerator,
      bus as unknown as RunEventBus, projection as unknown as RunRecoveryProjectionService,
      { getOptional: () => undefined } as unknown as ConfigService);
    return { service, repository, bus, projection, report, saved, run };
  }

  it('reconciles a committed JSONB report after a failed live publish with the same event identity', async () => {
    const { service, bus, saved, report, repository } = setup();
    bus.publish.onFirstCall().rejects(new Error('transport unavailable'));
    await assert.rejects(service.report('owner', 'child', 'report-call', report.message));
    sinon.assert.notCalled(repository.markPublished);
    await service.reconcile();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, report.id);
    assert.equal(saved[0].runId, 'current-parent');
    assert.equal(saved[0].type, 'subagent.progress');
    sinon.assert.calledOnceWithExactly(repository.markPublished, report.id);
  });

  it('recovers an uncertain append after reading the same payload with reordered JSONB keys', async () => {
    const { service, saved, repository, report } = setup({ failAfterAppend: true });
    await service.report('owner', 'child', 'report-call', report.message);
    assert.equal(saved.length, 1);
    sinon.assert.calledOnceWithExactly(repository.markPublished, report.id);
  });

  it('persists parent intermediate text once across JSONB retries and rejects conflicting messages or terminal publication', async () => {
    const { service, saved, run } = setup();
    await service.updateParent('owner', run.id, 'update-call', 'I narrowed the problem down.');
    await service.updateParent('owner', run.id, 'update-call', 'I narrowed the problem down.');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].type, 'message.intermediate.delta');
    assert.equal(run.status, 'running');
    await assert.rejects(service.updateParent('owner', run.id, 'update-call', 'Different text'), { code: 'idempotency_conflict' });
    run.status = 'completed';
    await assert.rejects(service.updateParent('owner', run.id, 'next-call', 'Another update'), { code: 'parent_run_closed' });
    assert.equal(saved.length, 1);
  });
});
