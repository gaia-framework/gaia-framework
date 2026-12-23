import { up as teamUp } from '../../db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as waitUp } from '../../db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { KnexRunExecutionSnapshotDao } from './KnexRunExecutionSnapshotDao.js';
import { KnexMediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import { WinstonLoggerService } from '../../../services/logging/WinstonLoggerService.js';
import { SubagentDispatchService } from '../../../../application/services/subagents/SubagentDispatchService.js';
import { SubagentPolicyResolver } from '../../../../application/policies/subagents/SubagentPolicyResolver.js';
import { SubagentAppService } from '../../../../application/services/subagents/SubagentAppService.js';
import { ConfigService } from '@gaia-framework/config';
import { KnexSubagentRepository } from '../../repositories/subagents/KnexSubagentRepository.js';
import { RunRepositoryImpl } from '../../repositories/runs/RunRepositoryImpl.js';

describe('KnexRunExecutionSnapshotDao recovery eligibility', () => {
  let db: Knex;
  let dao: KnexRunExecutionSnapshotDao;
  const now = new Date('2026-10-20T12:00:00Z');

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
      table.string('conversationId').notNullable();
      table.string('triggerMessageId').notNullable();
      table.string('status').notNullable();
      table.string('statusDetail').nullable();
      table.timestamp('cancelRequestedAt').nullable();
      table.string('engineType').notNullable();
      table.string('subagentId').nullable();
      table.string('parentRunId').nullable();
      table.string('rootRunId').nullable();
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.json('payload').notNullable();
      table.json('inspectionVersions');
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId').notNullable();
      table.timestamp('expiresAt').notNullable();
    });
    await db.schema.createTable('subagent_waits', table => {
      table.string('parentRunId').primary();
      table.string('userId').notNullable();
    });
    await db.schema.alterTable('subagent_waits', table => table.bigInteger('timeoutAt').nullable());
    await db.schema.createTable('subagent_observations', table => {
      table.string('parentRunId'); table.string('childRunId'); table.string('userId');
    });
    await db.schema.createTable('users', table => table.string('id').primary());
    await db('users').insert({ id: 'owner' });
    await teamUp(db);
    await waitUp(db);
    await db.schema.createTable('subagent_wait_runs', table => {
      table.string('parentRunId').notNullable();
      table.string('childRunId').notNullable();
    });
    await db.schema.createTable('subagent_reports', table => {
      table.string('id').primary();
      table.string('userId').notNullable();
      table.string('parentRunId').notNullable();
      table.string('childRunId').notNullable();
      table.string('deliveredBy').nullable();
    });
    dao = new KnexRunExecutionSnapshotDao(sinon.createStubInstance(WinstonLoggerService), db, new KnexMediaReferenceRecorder());
  });

  afterEach(async () => { await db.destroy(); });

  it('freezes admission revisions across retries and honors the diagnostics switch', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('observability.runDiagnostics.enabled').returns(false);
    const media = sinon.createStubInstance(KnexMediaReferenceRecorder);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const input = {
      runId: 'run', userId: 'owner', conversationId: 'chat', triggerMessageId: 'message',
      model: 'chat', instructions: 'private', trimmedMessageHistory: [],
    };
    const active = new KnexRunExecutionSnapshotDao(logger, db, media);
    const disabled = new KnexRunExecutionSnapshotDao(logger, db, media, config);
    const captured = async () => (await db('run_execution_snapshots').where({ runId: 'run' }).first()).inspectionVersions;

    await active.save('run', input);
    const original = await captured();
    assert.ok(JSON.parse(original).instructions);
    await active.save('run', { ...input, instructions: 'changed' });
    assert.equal(await captured(), original);

    await disabled.save('off', { ...input, runId: 'off' });
    const inactive = await db('run_execution_snapshots').where({ runId: 'off' }).first();
    assert.equal(inactive.inspectionVersions, null);
    assert.equal((await disabled.getByRunId('off'))?.input.instructions, 'private');
  });

  it('pins the painted mask separately from the source until the Run snapshot is deleted', async () => {
    await db.schema.createTable('media', table => {
      table.string('id').primary(); table.string('status'); table.string('origin'); table.timestamp('listedAt');
      table.string('referenceState'); table.timestamp('updatedAt');
    });
    await db.schema.createTable('media_references', table => {
      table.string('mediaId'); table.string('ownerType'); table.string('ownerId'); table.string('contentPath'); table.string('contentPathHash');
      table.unique(['mediaId', 'ownerType', 'ownerId', 'contentPathHash']);
    });
    await db('media').insert(['source', 'mask'].map(id => ({ id, status: 'ready', origin: 'tool_output', referenceState: 'pending_reference' })));
    const imageEditSelection = { model: 'bfl/flux-3.1-image', maskMediaId: 'mask', maskSourceMediaId: 'source' };
    const input = { runId: 'run', userId: 'owner', conversationId: 'chat', triggerMessageId: 'message', instructions: '', model: 'chat',
      imageEditSelection, trimmedMessageHistory: [{ id: 'message', role: 'user' as const, content: [{ type: 'image' as const, mediaId: 'source' }] }] };
    await dao.save('run', input);
    const refs = db('media_references').where({ ownerId: 'run', ownerType: 'run_snapshot' });
    assert.deepEqual(new Set(await refs.clone().pluck('mediaId')), new Set(['source', 'mask']));
    assert.equal((await refs.clone().where({ mediaId: 'mask' }).first()).contentPath, '$.imageEditSelection.maskMediaId');
    assert.deepEqual((await dao.getByRunId('run'))?.input.imageEditSelection, imageEditSelection);
    await assert.rejects(dao.save('run', { ...input, imageEditSelection: { ...imageEditSelection, maskMediaId: 'missing' } }));
    assert.deepEqual((await dao.getByRunId('run'))?.input.imageEditSelection, imageEditSelection);
    await dao.deleteByRunId('run');
    assert.deepEqual(await refs.clone().pluck('mediaId'), []);
  });

  async function insertRun(id: string, overrides: Partial<Run> = {}, snapshot = true) {
    const run = { id, userId: 'owner', conversationId: `conversation-${id}`, triggerMessageId: `trigger-${id}`,
      status: 'running', engineType: 'native', createdAt: now, updatedAt: now, ...overrides };
    await db('runs').insert(run);
    if (snapshot) await db('run_execution_snapshots').insert({ runId: id,
      payload: JSON.stringify({ runId: id, userId: run.userId, conversationId: run.conversationId,
        triggerMessageId: run.triggerMessageId, model: 'fixture/model', instructions: '', trimmedMessageHistory: [],
        ...(run.subagentId ? { subagentBudget: true } : {}) }),
      createdAt: now, updatedAt: now });
  }

  async function wait(parentRunId: string, childRunIds: string[], userId = 'owner') {
    await db('subagent_waits').insert({ parentRunId, userId });
    if (childRunIds.length) await db('subagent_wait_runs').insert(childRunIds.map(childRunId => ({ parentRunId, childRunId })));
  }

  it('finds newer stale child and ordinary Runs beyond more than a full batch of unfinished parked parents', async () => {
    const older = new Date(now.getTime() - 60_000);
    for (let index = 0; index < 101; index++) {
      const parentId = `parked-${index}`;
      const childId = `busy-${index}`;
      await insertRun(parentId, { statusDetail: 'waiting_for_subagents', updatedAt: older });
      await insertRun(childId, { status: 'queued', statusDetail: 'queued_subagent' }, false);
      await wait(parentId, [childId]);
    }
    await insertRun('stale-child', { subagentId: 'worker', parentRunId: 'parked-0', rootRunId: 'parked-0' });
    await insertRun('ordinary');
    await insertRun('not-admitted', { status: 'queued', statusDetail: 'queued_subagent', updatedAt: older });

    const recovered = await dao.listRecoverableRuns(now, 100);
    assert.deepEqual(new Set(recovered.map(candidate => candidate.run.id)), new Set(['stale-child', 'ordinary']));
    assert.equal(recovered.find(candidate => candidate.run.id === 'stale-child')?.input.subagentBudget, true);
  });

  it('retains cancellation and owned ready waits while excluding missing or foreign child authority and active leases', async () => {
    await insertRun('ready', { statusDetail: 'waiting_for_subagents' });
    for (const status of ['completed', 'failed', 'cancelled'] as const)
      await insertRun(`child-${status}`, { status }, false);
    await wait('ready', ['child-completed', 'child-failed', 'child-cancelled']);
    await insertRun('cancelling', { statusDetail: 'waiting_for_subagents', cancelRequestedAt: now });
    await insertRun('busy-child', {}, false);
    await wait('cancelling', ['busy-child']);
    await insertRun('missing-child', { statusDetail: 'waiting_for_subagents' });
    await wait('missing-child', ['absent']);
    await insertRun('foreign-child', { userId: 'other-owner', status: 'completed' }, false);
    await insertRun('foreign-child-wait', { statusDetail: 'waiting_for_subagents' });
    await wait('foreign-child-wait', ['foreign-child']);
    await insertRun('foreign-wait', { statusDetail: 'waiting_for_subagents' });
    await wait('foreign-wait', [], 'other-owner');
    await insertRun('leased', { statusDetail: 'waiting_for_subagents' });
    await wait('leased', ['child-completed']);
    await db('run_processing_leases').insert({ runId: 'leased', ownerId: 'active-worker', expiresAt: new Date(now.getTime() + 60_000) });

    const recovered = await dao.listRecoverableRuns(now, 100);
    assert.deepEqual(new Set(recovered.map(candidate => candidate.run.id)), new Set(['ready', 'cancelling']));
  });

  it('matches any on new terminal outcomes before pagination and recovers owner edits independently', async () => {
    const workers = new KnexSubagentRepository(db);
    for (const id of ['all', 'acknowledged', 'any', 'edited', 'cancelled', 'failed']) {
      await insertRun(id, { statusDetail: 'waiting_for_subagents' });
      const status = id === 'failed' || id === 'cancelled' ? id : 'completed';
      await insertRun(`${id}-finished`, { status }, false);
      await insertRun(`${id}-busy`, { status: 'running' }, false);
      await wait(id, [`${id}-finished`, `${id}-busy`]);
    }
    await db('subagent_waits').whereNotIn('parentRunId', ['all', 'edited']).update({ matchMode: 'any' });
    await db('subagent_observations').insert({
      userId: 'owner', parentRunId: 'acknowledged', childRunId: 'acknowledged-finished'
    });
    await db('subagent_boards').insert({
      rootRunId: 'edited', userId: 'owner', status: 'active', revision: 2, wakeRevision: 2, data: '{}'
    });
    const expected = ['any', 'cancelled', 'edited', 'failed'];
    const recovered = await dao.listRecoverableRuns(now, expected.length);
    assert.deepEqual(recovered.map(item => item.run.id).sort(), expected);
    for (const id of ['all', 'acknowledged', ...expected])
      assert.equal(await workers.isWaitReady('owner', id, now), expected.includes(id));
    await db('subagent_waits').where({ parentRunId: 'edited' }).update({ reason: 'join' });
    assert.equal(await workers.isWaitReady('owner', 'edited', now), false);
  });

  it('admits owned selected-child progress waits to recovery before child completion without reviving consumed or unrelated reports', async () => {
    const cases = ['report-ready', 'consumed', 'foreign-owner', 'wrong-parent', 'unselected', 'actively-leased'];
    for (const id of cases) {
      await insertRun(id, { statusDetail: 'waiting_for_subagents' });
      await insertRun(`${id}-child`, { parentRunId: id, subagentId: 'worker' }, false);
      await wait(id, [`${id}-child`]);
      await db('subagent_reports').insert({ id: `${id}-report`, userId: id === 'foreign-owner' ? 'another-owner' : 'owner',
        parentRunId: id === 'wrong-parent' ? 'previous-parent' : id,
        childRunId: id === 'unselected' ? 'other-child' : `${id}-child`, deliveredBy: id === 'consumed' ? 'wait-receipt' : null });
    }
    await db('run_processing_leases').insert({ runId: 'actively-leased', ownerId: 'current-processor', expiresAt: new Date(now.getTime() + 60_000) });
    const recovered = await dao.listRecoverableRuns(now, 100);
    assert.deepEqual(recovered.map(candidate => candidate.run.id), ['report-ready']);
    assert.equal((await db('runs').where({ id: 'report-ready-child' }).first()).status, 'running');
    await db('subagent_reports').where({ id: 'report-ready-report' }).update({ deliveredBy: 'durable-receipt' });
    assert.deepEqual(await dao.listRecoverableRuns(now, 100), []);
  });

  it('recovers newer standalone delegated work past full batches of unrelated Runs and parked approval or voice waits', async () => {
    const older = new Date(now.getTime() - 60_000);
    for (let index = 0; index < 101; index++) {
      await insertRun(`approval-${index}`, { subagentId: 'worker', statusDetail: 'waiting_for_approval', updatedAt: older });
      await insertRun(`voice-${index}`, { subagentId: 'worker', statusDetail: 'waiting_for_voice_context', updatedAt: older });
      await insertRun(`ordinary-${index}`, { updatedAt: older });
    }
    await insertRun('stale-child', { subagentId: 'worker' });
    await insertRun('stale-parent');
    const parent = (await dao.getByRunId('stale-parent'))!;
    await db('run_execution_snapshots').where({ runId: 'stale-parent' })
      .update({ payload: JSON.stringify({ ...parent.input, subagentCoordination: true }) });
    for (const statusDetail of ['waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_subagents'] as const)
      await insertRun(`cancel-${statusDetail}`, { subagentId: 'worker', statusDetail, cancelRequestedAt: now });
    await insertRun('not-admitted', { subagentId: 'worker', status: 'queued', statusDetail: 'queued_subagent', cancelRequestedAt: now });

    const workers = sinon.createStubInstance(KnexSubagentRepository);
    workers.listAdmissionsForClosedParents.resolves([]);
    workers.listReadyWaits.resolves([]);
    const runs = sinon.createStubInstance(RunRepositoryImpl);
    runs.getById.callsFake(async id => {
      const row = await db('runs').where({ id }).first();
      return row ? { ...row, createdAt: now, updatedAt: now } : null;
    });
    const admission = { dispatch: sinon.stub().resolves(), prepare: sinon.stub(), cancel: sinon.stub(), reject: sinon.stub() };
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.returns('memory');
    const policy = sinon.createStubInstance(SubagentPolicyResolver);
    policy.resolveScheduling.returns({ maxConcurrent: 1, maxConcurrentPerUser: 1, userLimits: {} });
    const dispatcher = new SubagentDispatchService(workers, runs, dao, admission,
      sinon.createStubInstance(WinstonLoggerService), config, sinon.createStubInstance(SubagentAppService), policy);
    const expected = new Set(['stale-child', 'stale-parent', 'cancel-waiting_for_approval',
      'cancel-waiting_for_voice_context', 'cancel-waiting_for_subagents']);

    await dispatcher.dispatchPending();
    assert.deepEqual(new Set(admission.dispatch.args.map(([input]) => input.runId)), expected);
    assert.equal(admission.dispatch.callCount, expected.size);
    // The generic persistent-recovery caller retains its existing candidate semantics.
    const ordinary = await dao.listRecoverableRuns(now, 100);
    assert.equal(ordinary.length, 100);
    assert.ok(ordinary.every(candidate => candidate.run.updatedAt.getTime() === older.getTime()));
  });

  it('combines cursor paging with delegated deadline and cancellation eligibility without reviving unlimited parked work', async () => {
    const expected: string[] = [];
    for (const statusDetail of ['waiting_for_subagents', 'waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_recovery'] as const) {
      for (const deadline of ['unlimited', 'future', 'expired'] as const) {
        const id = `${statusDetail}-${deadline}`;
        await insertRun(id, { subagentId: 'worker', statusDetail });
        const snapshot = (await dao.getByRunId(id))!;
        await db('run_execution_snapshots').where({ runId: id }).update({ payload: JSON.stringify({
          ...snapshot.input, execution: { durable: true, maxToolCallRounds: null,
            ...(deadline === 'unlimited' ? {} : { deadlineAt: new Date(now.getTime() + (deadline === 'expired' ? -1 : 60_000)).toISOString() }) },
        }) });
        if (deadline === 'expired') expected.push(id);
      }
    }
    await insertRun('cancel-recovery', { subagentId: 'worker', statusDetail: 'waiting_for_recovery', cancelRequestedAt: now });
    await insertRun('workspace', { subagentId: 'worker', statusDetail: 'waiting_for_workspace' });
    await insertRun('queued-admission', { subagentId: 'worker', status: 'queued', statusDetail: 'queued_subagent', cancelRequestedAt: now });
    expected.push('cancel-recovery', 'workspace');

    const scoped = await dao.listRecoverableRuns(now, 100, undefined, 'delegated');
    assert.deepEqual(new Set(scoped.map(candidate => candidate.run.id)), new Set(expected));
    const first = await dao.listRecoverableRuns(now, 2, undefined, 'delegated');
    const last = first.at(-1)!;
    const second = await dao.listRecoverableRuns(now, 100, { updatedAt: last.run.updatedAt, runId: last.run.id }, 'delegated');
    assert.deepEqual([...first, ...second].map(candidate => candidate.run.id), scoped.map(candidate => candidate.run.id));
  });

});
