import 'reflect-metadata';
import assert from 'node:assert/strict';
import { knex, type Knex } from 'knex';
import { KnexRunExecutionPolicyRepository } from './KnexRunExecutionPolicyRepository.js';
import { up } from '../../db/knex/migrations/runs/20261025000200_add_run_policy_extensions.js';

describe('owner-authorized Run execution policy extensions', () => {
  let db: Knex;
  let repository: KnexRunExecutionPolicyRepository;
  const extension = () => ({ idempotencyKey: 'owner-request', expectedRevision: 0, limits: { maxToolCallRounds: 20 } });

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('runs', table => {
      table.string('id').primary();
      table.string('userId');
      table.string('status');
      table.string('statusDetail');
      table.timestamp('cancelRequestedAt');
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
    });
    await db.schema.createTable('run_execution_snapshots', table => {
      table.string('runId').primary();
      table.json('payload');
      table.timestamp('updatedAt');
    });
    await db.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.timestamp('expiresAt');
    });
    await up(db);
    await db('runs').insert({
      id: 'run',
      userId: 'owner',
      status: 'running',
      statusDetail: 'waiting_for_budget',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    await db('run_execution_snapshots').insert({
      runId: 'run',
      payload: JSON.stringify({
        runId: 'run',
        userId: 'owner',
        preserved: 'original input and history',
        execution: {
          durable: true,
          version: 1,
          maxToolCallRounds: 10,
          deadlineAt: new Date(Date.now() - 1000).toISOString()
        },
      })
    });
    repository = new KnexRunExecutionPolicyRepository(db);
  });
  afterEach(async () => {
    await db.destroy();
  });

  it('persists a monotonic extension without replacing history or admitting execution', async () => {
    const result = await repository.extend('run', 'owner', extension());

    assert.equal(result.revision, 1);
    assert.equal(result.settings.maxToolCallRounds, 20);
    const snapshot = JSON.parse((await db('run_execution_snapshots').first()).payload);

    assert.equal(snapshot.preserved, 'original input and history');
    assert.equal((await db('runs').first()).statusDetail, 'waiting_for_budget');
    assert.equal(await repository.getRevision('run', 'owner'), 1);
  });

  it('replays the same owner request once and rejects changed idempotency payloads', async () => {
    const result = await repository.extend('run', 'owner', extension());

    assert.deepEqual(await repository.extend('run', 'owner', extension()), result);
    await assert.rejects(repository.extend('run', 'owner', { ...extension(), limits: { maxToolCallRounds: 30 } }), { code: 'idempotency_conflict' });
    assert.equal((await db('run_execution_policy_extensions')).length, 1);
  });

  it('rejects another owner without exposing or changing policy', async () => {
    await assert.rejects(repository.extend('run', 'stranger', extension()), { code: 'not_found' });
    await assert.rejects(repository.getRevision('run', 'stranger'), { code: 'not_found' });
    assert.equal((await db('run_execution_policy_extensions')).length, 0);
  });

  it('rejects stale revisions and decreasing limits', async () => {
    await assert.rejects(repository.extend('run', 'owner', { ...extension(), expectedRevision: 1 }), { code: 'revision_conflict' });
    await assert.rejects(repository.extend('run', 'owner', { ...extension(), limits: { maxToolCallRounds: 9 } }), { code: 'invalid_extension' });
    assert.equal(await repository.getRevision('run', 'owner'), 0);
  });

  it('allows explicit unlimited limits and refuses to reintroduce a ceiling', async () => {
    const result = await repository.extend('run', 'owner', { ...extension(), limits: { maxToolCallRounds: null, deadlineAt: null } });

    assert.equal(result.settings.maxToolCallRounds, null);
    assert.equal(result.settings.deadlineAt, undefined);
    await assert.rejects(repository.extend('run', 'owner', { idempotencyKey: 'second', expectedRevision: 1, limits: { maxToolCallRounds: 50 } }), { code: 'invalid_extension' });
  });

  it('extends absolute deadlines rather than resetting elapsed duration on restart', async () => {
    const deadlineAt = new Date(Date.now() + 60_000).toISOString();
    const result = await repository.extend('run', 'owner', { ...extension(), limits: { deadlineAt } });

    assert.equal(result.settings.deadlineAt, deadlineAt);
    await assert.rejects(repository.extend('run', 'owner', {
      idempotencyKey: 'second',
      expectedRevision: 1,
      limits: { deadlineAt: new Date(Date.now() - 1).toISOString() }
    }), { code: 'invalid_extension' });
  });

  it('refuses a running worker lease or concurrent cancellation', async () => {
    await db('run_processing_leases').insert({ runId: 'run', expiresAt: new Date(Date.now() + 30_000) });
    await assert.rejects(repository.extend('run', 'owner', extension()), { code: 'execution_busy' });
    await db('run_processing_leases').delete();
    await db('runs').update({ cancelRequestedAt: new Date() });
    await assert.rejects(repository.extend('run', 'owner', extension()), { code: 'not_paused' });
  });

  it('does not upgrade legacy snapshots without execution checkpoints', async () => {
    await db('run_execution_snapshots').update({ payload: JSON.stringify({ runId: 'run', userId: 'owner' }) });
    await assert.rejects(repository.extend('run', 'owner', extension()), { code: 'invalid_extension' });
    assert.equal(await repository.getRevision('run', 'owner'), 0);
  });

  it('serializes competing owner extensions so one revision wins', async () => {
    const results = await Promise.allSettled([
      repository.extend('run', 'owner', extension()),
      repository.extend('run', 'owner', { ...extension(), idempotencyKey: 'competing' }),
    ]);

    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await repository.getRevision('run', 'owner'), 1);
  });
});
