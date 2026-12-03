import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { KnexRunExecutionSnapshotDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexRunExecutionSnapshotDao.js';
import { KnexMediaReferenceRecorder } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import type { Run } from '../../../../src/core/domain/models/runs/Run.js';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.ts';

describe('Standalone delegated recovery through PostgreSQL JSONB', function () {
  this.timeout(120_000);
  let resources: Awaited<ReturnType<typeof startSubagentDistributedResources>>;
  let database: Knex;

  before(async function () {
    if (process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();
    resources = await startSubagentDistributedResources();
    const env = resources.environment;
    database = createKnex({ client: 'pg', connection: { host: env.POSTGRES_DATABASE_URL,
      port: Number(env.POSTGRES_PORT), user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD,
      database: env.POSTGRES_DATABASE_NAME }, pool: { min: 0, max: 1 } });
    await database.schema.createTable('runs', table => {
      table.uuid('id').primary();
      for (const column of ['userId', 'conversationId', 'triggerMessageId', 'status', 'statusDetail', 'engineType']) table.string(column);
      for (const column of ['createdAt', 'updatedAt', 'cancelRequestedAt']) table.timestamp(column, { useTz: true });
    });
    await database.schema.createTable('run_execution_snapshots', table => {
      table.uuid('runId').primary(); table.jsonb('payload');
      table.timestamp('createdAt', { useTz: true }); table.timestamp('updatedAt', { useTz: true });
    });
    await database.schema.createTable('run_processing_leases', table => {
      table.uuid('runId').primary(); table.string('ownerId'); table.timestamp('expiresAt', { useTz: true });
    });
    await database.schema.createTable('subagent_waits', table => { table.uuid('parentRunId').primary(); table.string('userId'); });
    await database.schema.createTable('subagent_wait_runs', table => { table.uuid('parentRunId'); table.uuid('childRunId'); });
    await database.schema.createTable('subagent_reports', table => {
      table.uuid('id').primary(); table.string('userId'); table.uuid('parentRunId'); table.uuid('childRunId'); table.string('deliveredBy');
    });
  });

  after(async () => {
    await database?.destroy();
    await resources?.close();
  });

  it('filters parked and unrelated snapshots before the batch limit while preserving cancellations and generic recovery', async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 60_000);
    const insert = async (overrides: Partial<Run>, delegation: Record<string, boolean> = {}) => {
      const id = randomUUID();
      await database('runs').insert({ id, userId: 'owner', conversationId: randomUUID(), triggerMessageId: randomUUID(),
        status: 'running', engineType: 'native', createdAt: now, updatedAt: now, ...overrides });
      await database('run_execution_snapshots').insert({ runId: id, payload: JSON.stringify({ runId: id, userId: 'owner',
        model: 'fixture/model', trimmedMessageHistory: [], ...delegation }), createdAt: now, updatedAt: now });
      return id;
    };
    for (let index = 0; index < 101; index++) {
      await insert({ statusDetail: 'waiting_for_approval', updatedAt: older }, { subagentBudget: true });
      await insert({ statusDetail: 'waiting_for_voice_context', updatedAt: older }, { subagentCoordination: true });
      await insert({ updatedAt: older });
    }
    const expected = [await insert({}, { subagentBudget: true }), await insert({}, { subagentCoordination: true })];
    for (const statusDetail of ['waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_subagents'] as const)
      expected.push(await insert({ statusDetail, cancelRequestedAt: now }, { subagentBudget: true }));
    await insert({ status: 'queued', statusDetail: 'queued_subagent', cancelRequestedAt: now }, { subagentBudget: true });
    await insert({ status: 'completed' }, { subagentBudget: true });
    await insert({}, { subagentCoordination: false, subagentBudget: false });
    const leased = await insert({}, { subagentBudget: true });
    await database('run_processing_leases').insert({ runId: leased, ownerId: 'active-worker', expiresAt: new Date(now.getTime() + 60_000) });
    const dao = new KnexRunExecutionSnapshotDao(sinon.createStubInstance(WinstonLoggerService), database, new KnexMediaReferenceRecorder());

    const recovered = await dao.listRecoverableRuns(now, 100, undefined, 'delegated');
    assert.deepEqual(new Set(recovered.map(candidate => candidate.run.id)), new Set(expected));
    assert.ok(recovered.every(candidate => candidate.input.subagentCoordination || candidate.input.subagentBudget));
    assert.equal(recovered.filter(candidate => candidate.run.cancelRequestedAt).length, 3);
    const generic = await dao.listRecoverableRuns(now, 100);
    assert.equal(generic.length, 100);
    assert.ok(generic.every(candidate => candidate.run.updatedAt.getTime() === older.getTime()));
  });
});
