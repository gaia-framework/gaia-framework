import { up as teamUp } from '../../db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as waitUp } from '../../db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { consumeCompletedRunCheckpoints } from './CompletedRunCheckpoints.js';
import { KnexRunDao } from './KnexRunDao.js';
import { KnexMediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import assert from 'node:assert/strict';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';
import { KnexRunExecutionSnapshotDao } from './KnexRunExecutionSnapshotDao.js';
import { PersistentRunRecoveryService } from '../../../orchestration/recovery/PersistentRunRecoveryService.js';
import type { StartRunInput } from '../../../../domain/services/runs/RunEngine.js';
import { RunAppServiceImpl } from '../../../../application/services/runs/RunAppServiceImpl.js';
import { KnexRunProcessingLeaseDao } from './KnexRunProcessingLeaseDao.js';
import { RunProcessingLeaseRepositoryImpl } from '../../repositories/runs/RunProcessingLeaseRepositoryImpl.js';
import { PersistentRunProcessingLeaseService } from '../../../orchestration/leases/PersistentRunProcessingLeaseService.js';
import { InMemoryRunProcessingLeaseService } from '../../../orchestration/leases/InMemoryRunProcessingLeaseService.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { RunRepositoryImpl } from '../../repositories/runs/RunRepositoryImpl.js';

describe('KnexRunDao', () => {
  let knex: Knex;
  let dao: KnexRunDao;

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('conversationId').notNullable();
      table.string('triggerMessageId').notNullable();
      table.string('userId').notNullable();
      table.string('origin').nullable();
      table.string('taskDefinitionId').nullable();
      table.string('taskExecutionId').nullable();
      table.string('deviceEventWatcherId').nullable();
      table.string('deviceEventId').nullable();
      table.string('status').notNullable();
      table.string('statusDetail').nullable();
      table.timestamp('cancelRequestedAt').nullable();
      table.string('engineType').notNullable();
      table.string('engineExecutionId').nullable();
      table.string('resultMessageId').nullable();
      table.text('errorMessage').nullable();
      table.string('errorCode').nullable();
      table.boolean('errorRetryable').nullable();
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
      table.timestamp('completedAt').nullable();
    });
    await knex.schema.createTable('run_events', table => {
      table.string('id').primary();
      table.string('runId').notNullable();
    });
    await knex.schema.createTable('run_execution_snapshots', table => {
      table.json('inspectionVersions');
      table.string('runId').primary();
      table.text('payload').notNullable();
    });
    await knex.schema.createTable('users', table => table.string('id').primary());
    await teamUp(knex);
    await knex.schema.createTable('subagents', table => {
      table.string('id').primary();
      table.string('parentRunId').notNullable();
      table.string('rootRunId');
      table.string('userId').notNullable();
    });
    await knex.schema.createTable('subagent_admissions', table => {
      table.string('runId').primary();
      table.string('parentRunId');
      table.string('rootRunId');
      table.string('userId').notNullable();
    });
    await knex.schema.createTable('run_approval_requests', table => {
      table.string('id').primary();
      table.string('runId').notNullable();
      table.string('status');
    });
    await knex.schema.createTable('run_approval_checkpoints', table => {
      table.string('id').primary();
      table.string('runId').notNullable();
      table.boolean('durableExecution').defaultTo(false);
      table.string('status');
      table.json('toolCalls');
      table.json('continuationDelta');
      table.timestamp('consumedAt');
      table.timestamp('updatedAt');
    });
    await knex.schema.createTable('tool_invocations', table => {
      table.string('id').primary();
      table.string('runId').notNullable();
    });
    await knex.schema.createTable('media_references', table => {
      table.string('mediaId').notNullable();
      table.string('ownerType').notNullable();
      table.string('ownerId').notNullable();
      table.string('contentPath').notNullable();
    });
    await knex.schema.createTable('media', table => {
      table.string('id').primary();
      table.string('status').notNullable();
      table.string('origin').notNullable();
      table.timestamp('listedAt').nullable();
      table.string('referenceState').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as LoggerService;
    dao = new KnexRunDao(logger, knex, new KnexMediaReferenceRecorder());
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it('retains a held decision on late parking but permits a still-pending prompt to park after release', async () => {
    const run = buildRun({ status: 'running', statusDetail: 'waiting_for_voice_context' });
    await dao.save(run);
    await knex('run_approval_requests').insert({ id: 'gate', runId: run.id, status: 'approved' });
    const park = () => dao.update({ ...run, statusDetail: 'waiting_for_approval' });
    expect((await park()).statusDetail).to.equal('waiting_for_voice_context');
    await knex('run_approval_requests').insert({ id: 'next', runId: run.id, status: 'pending' });
    expect((await park()).statusDetail).to.equal('waiting_for_approval');
  });

  it('reads only the owner-bound lifecycle columns and preserves the full Run date and detail semantics', async () => {
    const repository = new RunRepositoryImpl(dao);
    for (const run of [
      buildRun(),
      buildRun({ id: 'waiting', status: 'running', statusDetail: 'waiting_for_approval' }),
      buildRun({ id: 'cancel', status: 'cancelled', statusDetail: 'cancelling', cancelRequestedAt: new Date('2026-08-03T12:03:01.999Z') }),
    ]) {
      await dao.save(run);
      const saved = await dao.getById(run.id);
      assert.ok(saved);
      const { conversationId, status, statusDetail, cancelRequestedAt } = saved;
      const query = new Promise<{ sql: string; bindings: unknown[] }>(resolve => knex.once('query', resolve));
      assert.deepEqual(await repository.getRunState!(run.id, run.userId), { conversationId, status, statusDetail, cancelRequestedAt });
      const { sql, bindings } = await query;
      assert.match(sql.replaceAll('`', ''), /^select conversationId, status, statusDetail, cancelRequestedAt from runs where id = \? and userId = \?/i);
      assert.deepEqual(bindings.slice(0, 2), [run.id, run.userId]);
      assert.equal(await repository.getRunState!(run.id, 'different-owner'), null);
    }
    assert.equal(await repository.getRunState!('deleted-run', 'user-1'), null);
  });

  it('allows the lifecycle lookup to fall back to getById with a custom DAO', async () => {
    const run = buildRun();
    const legacyDao = Object.assign(Object.create(dao) as KnexRunDao, { getRunState: undefined });
    const repository = new RunRepositoryImpl(legacyDao);
    await repository.save(run);
    assert.equal(repository.getRunState, undefined);
    assert.equal((await repository.getById(run.id))?.userId, run.userId);
  });

  it('retires only settled durable checkpoints with the completed Run, retaining the receipt and continuation', async () => {
    const run = buildRun({ status: 'running' });
    await dao.save(run);
    const receipt = JSON.stringify([{ executionStatus: 'succeeded', output: { id: 'saved-memory' } }]);
    const base = { runId: run.id, status: 'executing', durableExecution: true, toolCalls: receipt, continuationDelta: '[]' };
    await knex('run_approval_checkpoints').insert([
      { ...base, id: 'done', continuationDelta: '["history"]' },
      { ...base, id: 'mixed', toolCalls: '[{"executionStatus":"succeeded"},{"executionStatus":"executing"}]' },
      { ...base, id: 'unknown', toolCalls: '[{}]' },
      { ...base, id: 'empty', toolCalls: '[]' },
      { ...base, id: 'pending', status: 'waiting' },
      { ...base, id: 'legacy', durableExecution: false },
    ]);
    const consumed = () => knex('run_approval_checkpoints').where({ status: 'consumed' }).pluck('id');
    expect(await knex.transaction(trx => consumeCompletedRunCheckpoints(trx, run.id))).to.equal(0);
    await dao.update({ ...run, status: 'completed', completedAt: new Date() });
    expect(await consumed()).to.deep.equal(['done']);
    const checkpoint = await knex('run_approval_checkpoints').where({ id: 'done' }).first();
    expect(checkpoint.toolCalls).to.equal(receipt);
    expect(checkpoint.continuationDelta).to.equal('["history"]');
    expect(checkpoint.consumedAt).to.exist;
    expect(await knex.transaction(trx => consumeCompletedRunCheckpoints(trx, run.id))).to.equal(0);
  });

  it('rolls back Run completion if checkpoint retirement fails', async () => {
    const run = buildRun({ status: 'running' });
    await dao.save(run);
    await knex('run_approval_checkpoints').insert({ id: 'done', runId: run.id,
      durableExecution: true, status: 'executing', toolCalls: '[{"executionStatus":"succeeded"}]' });
    await knex.raw(`CREATE TRIGGER reject_retirement BEFORE UPDATE ON run_approval_checkpoints
      BEGIN SELECT RAISE(ABORT, 'retirement failed'); END`);
    await assert.rejects(dao.update({ ...run, status: 'completed' }), /retirement failed/);
    expect((await dao.getById(run.id))?.status).to.equal('running');
  });

  it('finds older paused Runs before limiting active recovery listings and retains default history', async () => {
    await dao.save(buildRun({ id: 'approval', status: 'running', statusDetail: 'waiting_for_approval' }));
    await dao.save(buildRun({ id: 'queued', createdAt: new Date('2026-08-03T12:00:01Z') }));
    await dao.save(buildRun({ id: 'other-conversation', conversationId: 'other' }));
    for (let index = 0; index < 10; index++) {
      await dao.save(buildRun({
        id: `terminal-${index}`, status: index % 3 === 0 ? 'failed' : index % 3 === 1 ? 'cancelled' : 'completed',
        createdAt: new Date(Date.parse('2026-08-03T13:00:00Z') + index * 1000),
      }));
    }
    const service = Object.create(RunAppServiceImpl.prototype) as RunAppServiceImpl;
    Object.assign(service, {
      runRepository: new RunRepositoryImpl(dao),
      conversationRepository: { getConversationById: async () => ({ userId: 'user-1' }) },
    });

    const history = await service.listRuns('conversation-1', 'user-1', 10);
    expect(history).to.have.length(10);
    expect(history.every(run => ['completed', 'failed', 'cancelled'].includes(run.status))).to.equal(true);
    expect(await service.listRuns('conversation-1', 'user-1', 10, undefined, false)).to.deep.equal(history);
    expect((await service.listRuns('conversation-1', 'user-1', 10, undefined, true)).map(run => run.id))
      .to.deep.equal(['queued', 'approval']);
    expect((await service.listRuns('conversation-1', 'user-1', 1, undefined, true)).map(run => run.id))
      .to.deep.equal(['queued']);
    expect(await service.listRuns('conversation-1', 'other-user', 10, undefined, true)).to.deep.equal([]);
  });

  it('combines active and delegated filters before limiting the listing', async () => {
    await dao.save(buildRun({ id: 'active-parent', status: 'running', createdAt: new Date('2026-08-01') }));
    await dao.save(buildRun({ id: 'finished-parent', status: 'completed', createdAt: new Date('2026-08-02') }));
    await dao.save(buildRun({ id: 'active-ordinary', status: 'queued', createdAt: new Date('2026-08-03') }));
    await knex('subagent_admissions').insert([
      { runId: 'first-child', parentRunId: 'active-parent', userId: buildRun().userId },
      { runId: 'second-child', parentRunId: 'finished-parent', userId: buildRun().userId },
    ]);
    const service = Object.create(RunAppServiceImpl.prototype) as RunAppServiceImpl;
    Object.assign(service, {
      runRepository: new RunRepositoryImpl(dao),
      conversationRepository: { getConversationById: async () => ({ userId: buildRun().userId }) },
    });

    expect((await service.listRuns(buildRun().conversationId, buildRun().userId, 1, true, true)).map(run => run.id))
      .to.deep.equal(['active-parent']);
    expect((await service.listRuns(buildRun().conversationId, buildRun().userId, 1, false, true)).map(run => run.id))
      .to.deep.equal(['active-ordinary']);
    expect((await service.listRuns(buildRun().conversationId, buildRun().userId, 1, true, false)).map(run => run.id))
      .to.deep.equal(['finished-parent']);
  });

  it('filters delegated parents before limiting without duplicating parents or crossing conversations', async () => {
    await dao.save(buildRun({ id: 'delegated', createdAt: new Date('2026-08-01') }));
    await dao.save(buildRun({ id: 'ordinary', createdAt: new Date('2026-08-02') }));
    await dao.save(buildRun({ id: 'foreign', conversationId: 'other', createdAt: new Date('2026-08-03') }));
    await knex('subagents').insert([
      { id: 'worker-1', parentRunId: 'delegated', userId: buildRun().userId },
      { id: 'worker-2', parentRunId: 'delegated', userId: buildRun().userId },
      { id: 'worker-3', parentRunId: 'foreign', userId: buildRun().userId },
    ]);
    await knex('subagent_admissions').insert([
      { runId: 'child-1', parentRunId: 'delegated', userId: buildRun().userId },
      { runId: 'child-2', parentRunId: 'delegated', userId: buildRun().userId },
      { runId: 'child-3', parentRunId: 'foreign', userId: buildRun().userId },
    ]);
    const conversationId = buildRun().conversationId;

    expect((await dao.listByConversation(conversationId, 1, true)).map(run => run.id)).to.deep.equal(['delegated']);
    expect((await dao.listByConversation(conversationId, 10, true)).map(run => run.id)).to.deep.equal(['delegated']);
    expect((await dao.listByConversation(conversationId, 1, false)).map(run => run.id)).to.deep.equal(['ordinary']);
    expect((await dao.listByConversation(conversationId, 1)).map(run => run.id)).to.deep.equal(['ordinary']);
  });

  it('includes later parent Runs that participated through a retained worker admission', async () => {
    await dao.save(buildRun({ id: 'origin', createdAt: new Date('2026-08-01') }));
    await dao.save(buildRun({ id: 'retained-parent', createdAt: new Date('2026-08-02') }));
    await dao.save(buildRun({ id: 'ordinary', createdAt: new Date('2026-08-03') }));
    await knex('subagents').insert({ id: 'worker', parentRunId: 'origin', rootRunId: 'origin', userId: buildRun().userId });
    await knex('subagent_admissions').insert([
      { runId: 'first-assignment', parentRunId: 'origin', userId: buildRun().userId },
      { runId: 'next-assignment', parentRunId: 'retained-parent', userId: buildRun().userId },
      { runId: 'foreign-assignment', parentRunId: 'ordinary', userId: 'foreign-user' },
    ]);
    expect((await dao.listByConversation(buildRun().conversationId, 1, true)).map(run => run.id)).to.deep.equal(['retained-parent']);
    expect((await dao.listByConversation(buildRun().conversationId, 10, false)).map(run => run.id)).to.deep.equal(['ordinary']);
  });

  async function dispatchFailureFixture(local = false) {
    await knex.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      for (const column of ['acquiredAt', 'lastRenewedAt', 'expiresAt', 'createdAt', 'updatedAt']) table.timestamp(column).notNullable();
    });
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const config = { getOptionalNumber: () => 60_000 } as never;
    const leases = local ? new InMemoryRunProcessingLeaseService(config, logger)
      : new PersistentRunProcessingLeaseService(config,
        new RunProcessingLeaseRepositoryImpl(new KnexRunProcessingLeaseDao(logger, knex)), logger);
    const published: RunEvent[] = [];
    const app = Object.create(RunAppServiceImpl.prototype) as RunAppServiceImpl;
    Object.assign(app, {
      runRepository: dao, processingLeases: leases, loggerService: logger,
      runEventSequenceGenerator: { async next() { return 1; }, async clear() {} },
      async appendAndPublish(event: RunEvent) { published.push(event); },
    });
    const settle = (runId: string) => Reflect.apply(Reflect.get(app, 'failRunDispatch'), app,
      [runId, new Error('Queue unavailable')]) as Promise<void>;
    return { app, leases, published, settle };
  }

  for (const local of [false, true]) {
    it(`settles a queued failure without a snapshot using explicit ${local ? 'local' : 'persisted'} lease authority`, async () => {
      const { leases, published, settle } = await dispatchFailureFixture(local);
      const run = buildRun();
      await dao.save(run);
      await settle(run.id);
      expect((await dao.getById(run.id))?.status).to.equal('failed');
      expect(published.map(event => event.type)).to.deep.equal(['run.failed']);
      expect(await leases.tryAcquire(run.id, 'next-owner')).to.equal(true);
      await leases.release(run.id, 'next-owner');
    });
  }

  for (const race of ['busy', 'running', 'starts-before-read', 'lease-replaced', 'cancellation-wins'] as const) {
    it(`does not publish a false dispatch failure when ${race}`, async () => {
      const { app, leases, published, settle } = await dispatchFailureFixture();
      const run = buildRun({ status: race === 'running' ? 'running' : 'queued' });
      await dao.save(run);
      if (race === 'busy') await leases.tryAcquire(run.id, 'recovery-worker');
      if (race === 'starts-before-read') {
        const acquire = leases.tryAcquire.bind(leases);
        leases.tryAcquire = async (id, owner) => {
          const acquired = await acquire(id, owner);
          await knex('runs').where({ id }).update({ status: 'running' });
          return acquired;
        };
      }
      if (race === 'lease-replaced' || race === 'cancellation-wins') {
        Object.assign(app, { runRepository: {
          getById: dao.getById.bind(dao),
          async update(value: Run, authority: { runId: string; ownerId: string }) {
            if (race === 'lease-replaced') {
              await knex('run_processing_leases').where({ runId: run.id }).update({ ownerId: 'replacement-worker' });
            } else {
              await knex('runs').where({ id: run.id }).update({ status: 'cancelled', cancelRequestedAt: new Date() });
            }
            return dao.update(value, authority);
          },
        } });
      }
      await settle(run.id);
      expect(published).to.have.length(0);
      const expected = race === 'running' || race === 'starts-before-read' ? 'running'
        : race === 'cancellation-wins' ? 'cancelled' : 'queued';
      expect((await dao.getById(run.id))?.status).to.equal(expected);
      if (race === 'lease-replaced') {
        expect((await knex('run_processing_leases').where({ runId: run.id }).first()).ownerId).to.equal('replacement-worker');
      }
    });
  }

  it('fences worker transitions against lease replacement and expiry within the update transaction', async () => {
    await knex.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      table.timestamp('expiresAt').notNullable();
    });
    const run = buildRun();
    const authority = { runId: run.id, ownerId: 'first-worker' };
    await dao.save(run);
    await knex('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });

    const started = await dao.update({ ...run, status: 'running' }, authority);
    expect(started.status).to.equal('running');
    await knex('run_processing_leases').where({ runId: run.id }).update({ ownerId: 'replacement-worker' });

    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      await assert.rejects(dao.update({ ...started, status }, authority), RunExecutionLeaseLostError);
    }
    expect((await dao.getById(run.id))?.status).to.equal('running');
    await assert.rejects(dao.update(started, { ...authority, runId: 'different-run' }), RunExecutionLeaseLostError);

    await knex('run_processing_leases').where({ runId: run.id }).update({ expiresAt: new Date(0) });
    await assert.rejects(dao.update({ ...started, status: 'completed' }, {
      runId: run.id, ownerId: 'replacement-worker',
    }), RunExecutionLeaseLostError);

    // User-requested cancellation remains independent of worker ownership.
    expect((await dao.update({ ...started, status: 'cancelled', cancelRequestedAt: new Date() })).status).to.equal('cancelled');
  });

  it('persists fenced workspace waiting state and recovers its original attachment intent after lease release', async () => {
    await knex.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      table.timestamp('expiresAt').notNullable();
    });
    await knex.schema.alterTable('run_execution_snapshots', table => {
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await knex.schema.createTable('subagent_waits', table => {
      table.string('parentRunId').primary(); table.string('userId');
    });
    await knex.schema.alterTable('subagent_waits', table => table.bigInteger('timeoutAt').nullable());
    await knex.schema.createTable('subagent_observations', table => {
      table.string('parentRunId'); table.string('childRunId'); table.string('userId');
    });
    await waitUp(knex);
    await knex.schema.createTable('subagent_wait_runs', table => {
      table.string('parentRunId'); table.string('childRunId');
    });
    await knex.schema.createTable('subagent_reports', table => {
      table.string('id').primary(); table.string('parentRunId'); table.string('childRunId');
      table.string('userId'); table.string('deliveredBy').nullable();
    });
    const run = { ...buildRun(), status: 'running' as const };
    const authority = { runId: run.id, ownerId: 'attachment-worker' };
    await dao.save(run);
    await knex('run_processing_leases').insert({ ...authority, expiresAt: new Date(Date.now() + 60_000) });
    const waiting = await dao.update({ ...run, statusDetail: 'waiting_for_workspace', updatedAt: new Date() }, authority);
    expect(waiting.status).to.equal('running');
    expect((await dao.getById(run.id))?.statusDetail).to.equal('waiting_for_workspace');

    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const snapshots = new KnexRunExecutionSnapshotDao(logger, knex, new KnexMediaReferenceRecorder());
    const input: StartRunInput = {
      runId: run.id, userId: run.userId, conversationId: run.conversationId, triggerMessageId: run.triggerMessageId,
      model: 'fixture', instructions: '', trimmedMessageHistory: [], workspaceIds: ['retained-workspace'],
      execution: { durable: true, maxToolCallRounds: null },
    };
    await snapshots.save(run.id, input);
    const dispatched: StartRunInput[] = [];
    const recovery = new PersistentRunRecoveryService({
      getOptionalNumber: () => 10,
      getOptionalBoolean: (key: string) => key === 'ai.llm.options.execution.enabled',
    } as never, snapshots, dao, {
      async dispatchRun(value) { dispatched.push(value); return {}; },
    }, logger, { incrementCounter() {}, recordHistogram() {} } as never);
    expect(await recovery.recoverStaleRuns()).to.equal(0);
    expect(dispatched).to.have.length(0);
    await knex('run_processing_leases').where({ runId: run.id }).delete();
    expect(await recovery.recoverStaleRuns()).to.equal(1);
    expect(dispatched).to.deep.equal([input]);

    await knex('run_processing_leases').insert({ runId: run.id, ownerId: 'replacement-worker', expiresAt: new Date(Date.now() + 60_000) });
    await assert.rejects(dao.update({ ...waiting, statusDetail: undefined }, authority), RunExecutionLeaseLostError);
    expect((await dao.getById(run.id))?.statusDetail).to.equal('waiting_for_workspace');
  });

  it('atomically resumes only the observed recovery state for its owner', async () => {
    const waiting = { ...buildRun(), status: 'running' as const, statusDetail: 'waiting_for_recovery' as const };
    await dao.save(waiting);
    expect(await dao.resumeInterruptedRun(waiting.id, 'other-user', waiting.updatedAt)).to.be.null;
    const [first, duplicate] = await Promise.all([
      dao.resumeInterruptedRun(waiting.id, waiting.userId, waiting.updatedAt),
      dao.resumeInterruptedRun(waiting.id, waiting.userId, waiting.updatedAt),
    ]);

    expect([first, duplicate].filter(Boolean)).to.have.length(1);
    expect((await dao.getById(waiting.id))?.status).to.equal('queued');
  });

  it('records dispatch metadata only while its queued snapshot is still current', async () => {
    const queued = { ...buildRun(), statusDetail: 'queued_backpressure' as const };
    await dao.save(queued);
    expect(await dao.recordDispatchState(queued.id, {
      executionId: 'dispatch-1', clearDeferredStatus: true, expectedUpdatedAt: queued.updatedAt,
    })).to.equal(true);
    const dispatched = (await dao.getById(queued.id))!;
    expect(dispatched.engineExecutionId).to.equal('dispatch-1');
    expect(dispatched.statusDetail).to.be.undefined;
    expect(await dao.recordDispatchState(queued.id, {
      executionId: 'stale-dispatch', expectedUpdatedAt: queued.updatedAt,
    })).to.equal(false);

    const running = await dao.update({ ...dispatched, status: 'running', statusDetail: 'waiting_for_recovery' });
    expect(await dao.recordDispatchState(queued.id, {
      executionId: 'late-dispatch', expectedUpdatedAt: running.updatedAt,
    })).to.equal(false);
    expect((await dao.getById(queued.id))?.statusDetail).to.equal('waiting_for_recovery');
    expect((await dao.getById(queued.id))?.engineExecutionId).to.equal('dispatch-1');
  });

  it('does not resume a cancelled or changed recovery state', async () => {
    const waiting = { ...buildRun(), status: 'running' as const, statusDetail: 'waiting_for_recovery' as const };
    await dao.save(waiting);
    await knex('runs').where({ id: waiting.id }).update({ cancelRequestedAt: new Date() });

    expect(await dao.resumeInterruptedRun(waiting.id, waiting.userId, waiting.updatedAt)).to.be.null;
    expect((await dao.getById(waiting.id))?.status).to.equal('running');
  });

  it('does not let a stale dispatch snapshot regress a running Run', async () => {
    const queued = buildRun();
    await dao.save(queued);
    const workerSnapshot = await dao.getById(queued.id) as Run;
    const dispatchSnapshot = await dao.getById(queued.id) as Run;

    workerSnapshot.status = 'running';
    workerSnapshot.updatedAt = new Date('2026-08-03T12:00:01.000Z');
    await dao.update(workerSnapshot);

    dispatchSnapshot.engineExecutionId = 'bullmq:run-1';
    dispatchSnapshot.updatedAt = new Date('2026-08-03T11:59:59.000Z');
    const authoritative = await dao.update(dispatchSnapshot);

    expect(authoritative.status).to.equal('running');
    expect(authoritative.engineExecutionId).to.equal('bullmq:run-1');
    expect(authoritative.updatedAt.getTime()).to.equal(new Date('2026-08-03T12:00:01.000Z').getTime());
  });

  it('does not let stale worker completion override cancellation authority', async () => {
    const running = buildRun({ status: 'running' });
    await dao.save(running);
    const workerSnapshot = await dao.getById(running.id) as Run;
    const cancellation = await dao.getById(running.id) as Run;

    cancellation.cancelRequestedAt = new Date('2026-08-03T12:00:01.000Z');
    cancellation.statusDetail = 'cancelling';
    cancellation.updatedAt = cancellation.cancelRequestedAt;
    await dao.update(cancellation);

    workerSnapshot.status = 'completed';
    workerSnapshot.resultMessageId = 'message-1';
    workerSnapshot.completedAt = new Date('2026-08-03T12:00:02.000Z');
    workerSnapshot.updatedAt = workerSnapshot.completedAt;
    const authoritative = await dao.update(workerSnapshot);

    expect(authoritative.status).to.equal('running');
    expect(authoritative.statusDetail).to.equal('cancelling');
    expect(authoritative.cancelRequestedAt?.getTime())
      .to.equal(new Date('2026-08-03T12:00:01.000Z').getTime());
    expect(authoritative.resultMessageId).to.be.undefined;
  });

  it('keeps terminal Run state immutable', async () => {
    const completed = buildRun({
      status: 'completed',
      resultMessageId: 'message-1',
      completedAt: new Date('2026-08-03T12:00:01.000Z'),
    });
    await dao.save(completed);

    const stale = { ...completed, status: 'failed' as const, errorMessage: 'late failure' };
    const authoritative = await dao.update(stale);

    expect(authoritative.status).to.equal('completed');
    expect(authoritative.resultMessageId).to.equal('message-1');
    expect(authoritative.errorMessage).to.be.undefined;
  });

  it('round-trips typed failure metadata', async () => {
    const failed = buildRun({
      status: 'failed',
      errorMessage: 'The model provider did not respond in time. Please try again.',
      errorCode: 'provider_timeout',
      errorRetryable: true,
    });

    await dao.save(failed);

    const loaded = await dao.getById(failed.id);
    expect(loaded?.errorCode).to.equal('provider_timeout');
    expect(loaded?.errorRetryable).to.be.true;
  });

  it('removes every Run-owned media reference before retention cascades owner rows', async () => {
    const completedAt = new Date('2026-08-03T12:00:01.000Z');
    await dao.save(buildRun({ status: 'completed', completedAt, updatedAt: completedAt }));
    await knex('run_events').insert({ id: 'event-1', runId: 'run-1' });
    await knex('run_approval_requests').insert({ id: 'approval-request-1', runId: 'run-1' });
    await knex('run_approval_checkpoints').insert({ id: 'approval-checkpoint-1', runId: 'run-1' });
    await knex('tool_invocations').insert({ id: 'tool-1', runId: 'run-1' });
    await knex('media').insert({
      id: 'media-1',
      status: 'ready',
      origin: 'tool_output',
      listedAt: null,
      referenceState: 'referenced',
      updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    });
    await knex('media_references').insert([
      { mediaId: 'media-1', ownerType: 'run_snapshot', ownerId: 'run-1', contentPath: '$' },
      { mediaId: 'media-1', ownerType: 'run_continuation', ownerId: 'run-1', contentPath: '$' },
      { mediaId: 'media-1', ownerType: 'run_event', ownerId: 'event-1', contentPath: '$' },
      { mediaId: 'media-1', ownerType: 'run_approval', ownerId: 'approval-request-1', contentPath: '$' },
      { mediaId: 'media-1', ownerType: 'run_approval', ownerId: 'approval-checkpoint-1', contentPath: '$' },
      { mediaId: 'media-1', ownerType: 'tool_invocation', ownerId: 'tool-1', contentPath: '$' },
    ]);

    expect(await dao.deleteTerminalRunsOlderThan(new Date('2026-08-04T00:00:00.000Z'), 10)).to.equal(1);
    expect(await knex('media_references').count<{ count: number }>({ count: '*' }).first())
      .to.deep.include({ count: 0 });
    const detached = await knex('media').where({ id: 'media-1' }).first();
    expect(new Date(detached.updatedAt).getTime()).to.be.greaterThan(new Date('2026-08-01T00:00:00.000Z').getTime());
  });

  it('leaves active delegated snapshots to recovery in both the scan and conditional cleanup update', async () => {
    const cutoff = new Date('2026-08-03T12:01:00.000Z');
    for (const id of ['root', 'child', 'ordinary', 'no-snapshot']) await dao.save(buildRun({ id, status: 'running' }));
    await knex('run_execution_snapshots').insert([
      { runId: 'root', payload: JSON.stringify({ subagentCoordination: true }) },
      { runId: 'child', payload: JSON.stringify({ subagentBudget: true }) },
      { runId: 'ordinary', payload: JSON.stringify({ subagentCoordination: false }) },
    ]);

    expect((await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 100 })).map(run => run.id).sort())
      .to.deep.equal(['no-snapshot', 'ordinary']);
    for (const id of ['root', 'child']) {
      expect(await dao.failStaleInterruptedInMemoryRun(id, cutoff, 'Interrupted', cutoff)).to.be.null;
      expect((await dao.getById(id))?.status).to.equal('running');
    }
    expect((await dao.failStaleInterruptedInMemoryRun('ordinary', cutoff, 'Interrupted', cutoff))?.status).to.equal('failed');
  });

  it('pins terminal Runs referenced by retained workers and admissions while pruning ordinary history', async () => {
    for (const id of ['parent', 'root', 'current-parent', 'current-root', 'child', 'ordinary']) await dao.save(buildRun({ id, status: 'completed' }));
    await knex('subagents').insert({ id: 'worker', userId: 'user-1', parentRunId: 'parent', rootRunId: 'root' });
    await knex('subagent_admissions').insert({ runId: 'child', userId: 'user-1', parentRunId: 'current-parent', rootRunId: 'current-root' });

    expect(await dao.deleteTerminalRunsOlderThan(new Date('2026-08-04'), 1)).to.equal(1);
    expect(await dao.getById('ordinary')).to.be.null;
    for (const id of ['parent', 'root', 'current-parent', 'current-root', 'child']) expect((await dao.getById(id))?.status).to.equal('completed');

    await knex('subagents').delete();
    await knex('subagent_admissions').delete();

    expect(await dao.deleteTerminalRunsOlderThan(new Date('2026-08-04'), 10)).to.equal(5);
  });

  it('pages interrupted candidates by unique ID independently of timestamp precision or ties', async () => {
    const cutoff = new Date('2026-08-03T12:00:00.000Z');
    for (const id of ['c', 'a', 'b']) await dao.save(buildRun({ id, updatedAt: cutoff }));
    await dao.save(buildRun({ id: 'd', updatedAt: new Date(cutoff.getTime() + 1) }));
    await dao.save(buildRun({ id: 'approval', updatedAt: cutoff, statusDetail: 'waiting_for_approval' }));
    const first = await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 1 });
    expect(first.map(run => run.id)).to.deep.equal(['a']);
    const second = await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 1,
      after: { id: first[0].id } });
    expect(second.map(run => run.id)).to.deep.equal(['b']);
    const third = await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 1,
      after: { id: second[0].id } });
    expect(third.map(run => run.id)).to.deep.equal(['c']);
    expect(await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 1,
      after: { id: third[0].id } })).to.deep.equal([]);
  });

  it('protects pending, resumed, new and terminal Runs during a startup recheck', async () => {
    const cutoff = new Date('2026-08-03T12:00:00.000Z');
    await dao.save(buildRun({ id: 'abandoned', status: 'running' }));
    await dao.save(buildRun({ id: 'resumed', status: 'running' }));
    await dao.save(buildRun({ id: 'pending', status: 'running', statusDetail: 'waiting_for_approval' }));
    await dao.save(buildRun({ id: 'terminal', status: 'completed' }));
    const captured = await dao.listStaleInterruptedInMemoryRuns({ updatedBefore: cutoff, limit: 100 });
    expect(captured.map(run => run.id).sort()).to.deep.equal(['abandoned', 'resumed']);
    const later = new Date(cutoff.getTime() + 1);
    await dao.save(buildRun({ id: 'new', updatedAt: later, createdAt: later }));
    await knex('runs').where({ id: 'resumed' }).update({ updatedAt: later });

    const fail = (id: string) => dao.failStaleInterruptedInMemoryRun(id, cutoff, 'Interrupted', later);
    expect((await fail('abandoned'))?.status).to.equal('failed');
    for (const id of ['pending', 'resumed', 'new', 'terminal']) {
      expect(await fail(id)).to.be.null;
    }
    expect((await dao.getById('pending'))?.statusDetail).to.equal('waiting_for_approval');
    expect((await dao.getById('resumed'))?.status).to.equal('running');
    expect((await dao.getById('new'))?.status).to.equal('queued');
  });

  function buildRun(overrides: Partial<Run> = {}): Run {
    return {
      id: 'run-1',
      conversationId: 'conversation-1',
      triggerMessageId: 'message-0',
      userId: 'user-1',
      status: 'queued',
      engineType: 'native',
      createdAt: new Date('2026-08-03T12:00:00.000Z'),
      updatedAt: new Date('2026-08-03T12:00:00.000Z'),
      ...overrides,
    };
  }
});
