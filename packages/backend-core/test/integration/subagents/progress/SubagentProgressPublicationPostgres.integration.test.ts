import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { SubagentProgressService } from '../../../../src/core/application/services/subagents/SubagentProgressService.js';
import type { SubagentProgressRepository } from '../../../../src/core/domain/ports/repositories/subagents/SubagentProgressRepository.js';
import type { RunRepository } from '../../../../src/core/domain/ports/repositories/runs/RunRepository.js';
import { KnexRunEventSequenceGenerator } from '../../../../src/core/infrastructure/events/run-events/KnexRunEventSequenceGenerator.js';
import { RunEventRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/runs/RunEventRepositoryImpl.js';
import { KnexRunEventDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexRunEventDao.js';
import { KnexMediaReferenceRecorder } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { LoggerService } from '../../../../src/core/domain/ports/services/LoggerService.js';
import type { RunEventBus } from '../../../../src/core/domain/services/runs/RunEventBus.js';
import type { RunRecoveryProjectionService } from '../../../../src/core/domain/services/runs/RunRecoveryProjectionService.js';
import type { ConfigService } from '@gaia-framework/config';
import { KnexRunApprovalDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import type { MediaReferenceRecorder } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { up as createRunApprovalTables } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.ts';

describe('Subagent progress publication through PostgreSQL JSONB', function () {
  this.timeout(120_000);
  let resources: Awaited<ReturnType<typeof startSubagentDistributedResources>>;
  let database: Knex;

  before(async function () {
    if (process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();
    resources = await startSubagentDistributedResources();
    const env = resources.environment;
    database = createKnex({ client: 'pg', connection: { host: env.POSTGRES_DATABASE_URL,
      port: Number(env.POSTGRES_PORT), user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD,
      database: env.POSTGRES_DATABASE_NAME }, pool: { min: 0, max: 4 } });
    await database.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await database.schema.createTable('runs', table => { table.uuid('id').primary(); });
    await createRunApprovalTables(database);
    await database.schema.createTable('run_event_sequences', table => {
      table.uuid('runId').primary(); table.integer('lastSequence').notNullable();
    });
    await database.schema.createTable('run_events', table => {
      table.uuid('id').primary(); table.uuid('runId').references('id').inTable('runs'); table.integer('sequence');
      table.string('type'); table.jsonb('payload'); table.timestamp('createdAt');
    });
  });

  after(async () => {
    await database?.destroy();
    await resources?.close();
  });

  it('leaves the sequence available to the approval writer while a parent progress event waits for its Run', async () => {
    const runId = randomUUID();
    await database('runs').insert({ id: runId });
    await new KnexRunEventSequenceGenerator(database).initialize(runId);
    const events = new KnexRunEventDao({} as LoggerService, database, new KnexMediaReferenceRecorder());
    const approval = await database.transaction();
    try {
      await approval('runs').where({ id: runId }).forUpdate().first();
      const progress = events.appendOnce({
        runId, id: randomUUID(), type: 'subagent.progress', payload: {}, createdAt: new Date(),
      });
      // Observe the actual lock wait instead of guessing how fast the other connection is.
      const until = Date.now() + 10_000;
      while (true) {
        const blocked = await approval.raw(`SELECT EXISTS (
          SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting`);
        if (blocked.rows[0].waiting) break;
        assert(Date.now() < until, 'Expected a progress writer waiting for the parent Run lock');
        await delay(20);
      }
      await approval('run_event_sequences').where({ runId }).forUpdate().noWait().first();
      assert.equal(await new KnexRunEventSequenceGenerator(approval).next(runId), 1);
      await approval.commit();
      assert.equal((await progress).sequence, 2);
    } finally {
      if (!approval.isCompleted()) await approval.rollback();
    }
  });

  it('recovers the report outbox and retries the same update while rejecting different content', async () => {
    const run = { id: randomUUID(), userId: 'owner', status: 'running' };
    await database('runs').insert({ id: run.id });
    const report = { id: randomUUID(), subagentId: randomUUID(), childRunId: randomUUID(),
      parentRunId: run.id, sequence: 1, message: 'A meaningful milestone', createdAt: new Date() };
    let published = false;
    const repository = { append: async () => report,
      markPublished: async () => { published = true; },
      listUnpublished: async () => published ? [] : [{ userId: 'owner', report }] };
    const events = new RunEventRepositoryImpl(new KnexRunEventDao(
      {} as LoggerService, database, new KnexMediaReferenceRecorder(),
    ));
    const bus = { publish: sinon.stub().resolves() };
    bus.publish.onFirstCall().rejects(new Error('Live transport temporarily unavailable'));
    const publisher = () => new SubagentProgressService(repository as unknown as SubagentProgressRepository,
      { getById: async () => run } as unknown as RunRepository, events,
      new KnexRunEventSequenceGenerator(database),
      bus as unknown as RunEventBus, { applyEvent: async () => {} } as unknown as RunRecoveryProjectionService,
      { getOptional: () => undefined } as unknown as ConfigService);

    const service = publisher();
    await assert.rejects(service.report('owner', report.childRunId, 'report-call', report.message));
    assert.equal(published, false);
    const persisted = await database('run_events').where({ id: report.id }).first();
    assert.notEqual(JSON.stringify(persisted.payload), JSON.stringify({ subagentId: report.subagentId, report }),
      'The regression must exercise reordered PostgreSQL JSONB keys');
    await service.reconcile();
    assert.equal(published, true);
    assert.equal((await events.list(run.id)).length, 1);

    await service.updateParent('owner', run.id, 'update-call', 'Useful interim update');
    await service.updateParent('owner', run.id, 'update-call', 'Useful interim update');
    await assert.rejects(service.updateParent('owner', run.id, 'update-call', 'Different content'),
      { code: 'idempotency_conflict' });
    assert.equal((await events.list(run.id)).length, 2);

    // A worker and the recovery dispatcher can both publish before the outbox is marked.
    published = false;
    report.id = randomUUID();
    report.sequence++;
    await Promise.all([service.report('owner', report.childRunId, 'second-call', report.message),
      publisher().reconcile(), publisher().reconcile()]);
    await service.updateParent('owner', run.id, 'next-update', 'All workers reported');
    assert.deepEqual((await events.list(run.id)).map(item => item.sequence), [1, 2, 3, 4]);

  });

  it('retries equivalent checkpoint outcomes after a real JSONB roundtrip and rejects changed values or array order', async () => {
    const mediaReferences = {
      addReferences: sinon.stub().resolves(), replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(), deleteReferencesForOwners: sinon.stub().resolves(),
    } satisfies MediaReferenceRecorder;
    const dao = new KnexRunApprovalDao(database, mediaReferences);
    const runId = randomUUID();
    const checkpointId = randomUUID();
    const approvalId = randomUUID();
    const now = new Date();
    await database('runs').insert({ id: runId });
    await dao.createApprovalWithCheckpoint({ checkpoint: {
      id: checkpointId, runId, approvalRequestId: approvalId, provider: 'openai_responses', status: 'executing',
      baseSnapshotRunId: runId, baseMessageCount: 1, continuationDelta: [], createdAt: now, updatedAt: now,
      toolCalls: [{ providerCallId: 'call-1', toolName: 'subagent_spawn', toolArguments: {}, toolArgumentsHash: 'hash',
        approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'executing' }],
    }, request: {
      id: approvalId, runId, userId: 'owner', checkpointId, approvalBatchHash: 'batch', gatedToolCalls: [],
      status: 'approved', summary: 'Test checkpoint', metadata: null, createdAt: now,
      decidedAt: now, decidedByUserId: 'owner',
    } });
    const output = { subagentId: 'worker', details: { state: 'open', assignments: [
      { runId: 'first', status: 'queued' }, { runId: 'second', status: 'queued' },
    ] } };
    const error = { message: 'Try again', details: { retryable: true, reasons: ['safe', 'transient'] } };
    const result = { providerCallId: 'call-1', executionStatus: 'failed' as const, output, error };
    await dao.recordCheckpointToolCallResults(checkpointId, [result]);
    const stored = await dao.getCheckpointById(checkpointId);
    assert(stored);
    assert.notEqual(JSON.stringify(stored.toolCalls[0].output), JSON.stringify(output),
      'The regression must exercise output keys reordered by PostgreSQL JSONB');
    assert.notEqual(JSON.stringify(stored.toolCalls[0].error), JSON.stringify(error),
      'The regression must exercise error keys reordered by PostgreSQL JSONB');

    const repeated = await dao.recordCheckpointToolCallResults(checkpointId, [{ ...result,
      output: { details: { assignments: output.details.assignments.map(item => ({ status: item.status, runId: item.runId })), state: 'open' }, subagentId: 'worker' },
      error: { details: { reasons: ['safe', 'transient'], retryable: true }, message: 'Try again' },
    }]);
    assert.deepEqual(repeated.toolCalls, stored.toolCalls);

    for (const changed of [
      { ...result, output: { ...output, subagentId: 'changed' } },
      { ...result, error: { ...error, message: 'Different content' } },
      { ...result, output: { ...output, details: { ...output.details, assignments: [...output.details.assignments].reverse() } } },
      { ...result, error: { ...error, details: { ...error.details, reasons: [...error.details.reasons].reverse() } } },
    ]) {
      const before = await dao.getCheckpointById(checkpointId);
      await assert.rejects(dao.recordCheckpointToolCallResults(checkpointId, [changed]), /already has terminal output/);
      assert.deepEqual(await dao.getCheckpointById(checkpointId), before);
    }
  });
});
