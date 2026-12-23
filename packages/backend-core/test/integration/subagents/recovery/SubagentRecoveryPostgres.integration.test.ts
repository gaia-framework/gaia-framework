import { up as teamUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as teamDispatchUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261224000100_team_dispatch.js';
import { up as continuityUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261224000200_team_continuity.js';
import { up as waitUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import 'reflect-metadata';
import type { MetricsService } from '../../../../src/core/domain/ports/metrics/MetricsService.js';
import { KnexSubagentRepository } from '../../../../src/core/infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { KnexAgentTeamRepository } from '../../../../src/core/infrastructure/persistence/repositories/subagents/KnexAgentTeamRepository.js';
import { linkTeamAssignment } from '../../../../src/core/infrastructure/persistence/repositories/subagents/agentTeamFinalization.js';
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
      database: env.POSTGRES_DATABASE_NAME }, pool: { min: 0, max: 3 } });
    await database.schema.createTable('runs', table => {
      table.uuid('id').primary();
      table.uuid('parentRunId');
      table.uuid('subagentId');
      table.uuid('resultMessageId');
      table.timestamp('completedAt');
      for (const column of ['userId', 'conversationId', 'triggerMessageId', 'status', 'statusDetail', 'errorCode', 'engineType']) table.string(column);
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
    await database.schema.alterTable('subagent_waits', table => {
      table.bigInteger('timeoutAt').nullable();
      table.timestamp('createdAt');
      table.text('childRunIds');
    });
    await database.schema.createTable('subagent_observations', table => {
      table.uuid('parentRunId'); table.uuid('childRunId'); table.string('userId');
    });
    await database.schema.createTable('users', table => table.string('id').primary());
    await database.schema.createTable('subagent_roots', table => {
      table.uuid('rootRunId').primary();
      table.string('userId');
      table.timestamp('admissionClosedAt');
    });
    await teamUp(database);
    await teamDispatchUp(database);
    await continuityUp(database);
    await waitUp(database);
    await database.schema.createTable('subagent_wait_runs', table => { table.uuid('parentRunId'); table.uuid('childRunId'); });
    await database.schema.createTable('subagent_reports', table => {
      table.timestamp('createdAt');
      table.uuid('id').primary(); table.string('userId'); table.uuid('parentRunId'); table.uuid('childRunId'); table.string('deliveredBy');
    });
  });

  after(async () => {
    await database?.destroy();
    await resources?.close();
  });

  it('repairs a missed assignment settlement once across competing team dispatchers', async () => {
    const userId = randomUUID();
    const rootRunId = randomUUID();
    const childRunId = randomUUID();
    const subagentId = randomUUID();
    const owner = { userId, rootRunId, actor: 'lead' as const };
    const metrics = { isEnabled: () => true, setGauge: sinon.stub(), recordHistogram: sinon.stub() };
    const sampler = new KnexAgentTeamRepository(database, metrics as unknown as MetricsService);
    const teams = new KnexAgentTeamRepository(database);
    await database('users').insert({ id: userId });
    await database('runs').insert({ id: rootRunId, userId, status: 'running' });
    await teams.execute({
      ...owner, idempotencyKey: 'plan', hash: 'one',
      command: {
        kind: 'plan', objective: 'Check references', roles: [{ key: 'reader', name: 'Reader' }],
        limits: { maxTasks: 2, maxDependencies: 2, maxAttempts: 2, maxNotes: 2, messaging: false },
        tasks: [{ key: 'A', role: 'reader', instructions: 'Check references', acceptance: 'Citations', dependsOn: [] }],
      },
    });

    await database.transaction(async trx => {
      await trx('runs').insert({ id: childRunId, parentRunId: rootRunId, subagentId, userId, status: 'running' });
      await linkTeamAssignment(trx, {
        ...owner, idempotencyKey: 'assign', hash: 'two',
        command: { kind: 'assign', key: 'A', assignment: { expectedTaskRevision: 2, expectedBindingRevision: 1, inputs: [] } },
      }, subagentId, childRunId);
    });

    await sampler.sampleHealth();
    sinon.assert.calledWith(metrics.setGauge, 'gaia.agent_teams.workers', 1, { state: 'running' });
    sinon.assert.calledWith(metrics.setGauge, 'gaia.agent_teams.backlog', 1, { state: 'assigned' });
    assert.deepEqual(await teams.reconcilePending(10), []);

    const completedAt = new Date();
    await database('runs').where({ id: childRunId }).update({ status: 'completed', completedAt, resultMessageId: randomUUID() });
    await database('subagent_waits').insert({
      userId, parentRunId: rootRunId, childRunIds: JSON.stringify([childRunId]), createdAt: new Date(+completedAt - 700),
    });
    await database('subagent_wait_runs').insert({ parentRunId: rootRunId, childRunId });

    const workers = new KnexSubagentRepository(database, metrics as unknown as MetricsService);
    assert.equal(await workers.isWaitReady(userId, rootRunId, new Date(+completedAt + 125), 'execution'), true);
    sinon.assert.calledOnceWithExactly(metrics.recordHistogram, 'gaia.subagents.parent_wakeup', 0.125);
    await database('subagent_wait_runs').where({ parentRunId: rootRunId }).delete();
    await workers.clearWait(userId, rootRunId);
    const recovered = await Promise.all([teams.reconcilePending(10), teams.reconcilePending(10)]);

    assert.equal(recovered.flat().length, 1);
    assert.equal(recovered.flat()[0].tasks[0].state, 'review');
    assert.equal((await teams.events(userId, rootRunId, 0, 10)).items.length, 3);
    assert.equal(await teams.get(randomUUID(), rootRunId), undefined);

    await database('runs').where({ id: rootRunId }).update({ status: 'cancelled' });
    assert.equal((await teams.reconcilePending(10))[0].status, 'cancelled');
    await database('runs').whereIn('id', [rootRunId, childRunId]).delete();
    assert.deepEqual(await database('subagent_board_events').where({ rootRunId }), []);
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
