import 'reflect-metadata';
import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import { KnexSubagentProgressRepository } from './KnexSubagentProgressRepository.js';
import { up } from '../../db/knex/migrations/subagents/20261022000200_add_subagent_progress.js';

describe('Durable worker progress delivery', () => {
  let db: Knex;
  let repository: KnexSubagentProgressRepository;
  const now = new Date('2026-10-21T12:00:00Z');
  const limits = { maxReportsPerRun: 3, minIntervalMs: 2000 };

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', t => t.string('id').primary());
    await db.schema.createTable('subagents', t => {
      t.string('id').primary();
      t.string('userId');
      t.string('lifecycle');
    });
    await db.schema.createTable('runs', t => {
      t.string('id').primary();
      t.string('userId');
      t.string('status');
      t.string('subagentId');
      t.string('parentRunId');
      t.timestamp('cancelRequestedAt');
      t.timestamp('updatedAt');
    });
    await up(db);
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await db('subagents').insert({ id: 'worker', userId: 'owner', lifecycle: 'open' });
    await db('runs').insert([
      { id: 'parent', userId: 'owner', status: 'running', updatedAt: now },
      {
        id: 'child',
        userId: 'owner',
        status: 'running',
        subagentId: 'worker',
        parentRunId: 'parent',
        updatedAt: now
      },
    ]);
    repository = new KnexSubagentProgressRepository(db);
  });

  afterEach(async () => db.destroy());

  it('continues beyond 64 reports with rate control and bounded pending storage instead of lifetime exhaustion', async () => {
    const policy = { minIntervalMs: 1, maxPendingReportsPerRun: 2 };

    for (let index = 0; index < 70; index++) {
      const report = await repository.append('owner', 'child', `report-${index}`, `Milestone ${index}`, policy, new Date(now.getTime() + index));

      assert.equal(report.sequence, index + 1);
      await repository.take('owner', 'parent', ['child'], `receipt-${index}`);
    }

    await repository.append('owner', 'child', 'pending-1', 'First pending', policy, new Date(now.getTime() + 71));
    await repository.append('owner', 'child', 'pending-2', 'Second pending', policy, new Date(now.getTime() + 72));
    await assert.rejects(repository.append('owner', 'child', 'overflow', 'Overflow', policy, new Date(now.getTime() + 73)), { code: 'subagent_report_backpressure' });
    assert.equal((await repository.list('owner', 'worker', 1000)).length, 64);
    await repository.take('owner', 'parent', ['child'], 'drain');
    await repository.append('owner', 'child', 'resumed', 'Resumed', policy, new Date(now.getTime() + 74));
  });

  it('replays the same report and receipt after replacing the repository without consuming new reports', async () => {
    const first = await repository.append('owner', 'child', 'call-1', 'Database reachable', limits, now);

    assert.equal((await repository.append('owner', 'child', 'call-1', first.message, limits, now)).id, first.id);
    assert.equal(await repository.hasPending('owner', 'parent', ['child']), true);
    assert.deepEqual(await repository.take('owner', 'parent', ['child'], 'wait-1'), [first]);

    repository = new KnexSubagentProgressRepository(db);
    const next = await repository.append('owner', 'child', 'call-2', 'Authentication fails', limits, new Date(now.getTime() + 2000));

    assert.deepEqual(await repository.take('owner', 'parent', ['child'], 'wait-1'), [first]);
    assert.deepEqual(await repository.take('owner', 'parent', ['child'], 'wait-2'), [next]);
    assert.equal(await repository.hasPending('owner', 'parent', ['child']), false);
    assert.equal((await db('runs').where({ id: 'child' }).first()).status, 'running');
  });

  it('does not consume an empty wait, disclose another owner, or fabricate reports for a parent', async () => {
    assert.deepEqual(await repository.take('owner', 'parent', ['child'], 'wait-1'), []);
    const report = await repository.append('owner', 'child', 'report', 'Milestone', limits, now);

    assert.deepEqual(await repository.take('owner', 'parent', ['child'], 'wait-1'), [report]);
    await assert.rejects(repository.append('other', 'child', 'report', 'Milestone', limits, now), { code: 'subagent_not_found' });
    await assert.rejects(repository.append('owner', 'parent', 'report', 'Milestone', limits, now), { code: 'subagent_not_found' });
    assert.deepEqual(await repository.list('other', 'worker', 64), []);
    assert.equal(await repository.hasPending('other', 'parent', ['child']), false);
  });

  it('enforces rate, count and conflicting retry limits before another report is admitted', async () => {
    await repository.append('owner', 'child', 'first', 'First', limits, now);
    await assert.rejects(repository.append('owner', 'child', 'first', 'Changed', limits, now), { code: 'idempotency_conflict' });
    await assert.rejects(repository.append('owner', 'child', 'second', 'Second', limits, now), { code: 'subagent_report_limit' });
    await repository.append('owner', 'child', 'second', 'Second', limits, new Date(now.getTime() + 2000));
    await repository.append('owner', 'child', 'third', 'Third', limits, new Date(now.getTime() + 4000));
    await assert.rejects(repository.append('owner', 'child', 'fourth', 'Fourth', limits, new Date(now.getTime() + 6000)), { code: 'subagent_report_limit' });
    assert.equal((await repository.list('owner', 'worker', 64)).length, 3);
  });

  it('does not report or wake a terminal or cancelled parent, and cascades retention', async () => {
    await repository.append('owner', 'child', 'first', 'First', limits, now);
    await db('runs').where({ id: 'parent' }).update({ status: 'completed' });
    await assert.rejects(repository.append('owner', 'child', 'next', 'Next', limits, new Date(now.getTime() + 2000)), { code: 'parent_run_closed' });
    await assert.rejects(repository.take('owner', 'parent', ['child'], 'wait'), { code: 'parent_run_closed' });
    await db('runs').where({ id: 'parent' }).del();
    assert.deepEqual(await repository.list('owner', 'worker', 64), []);
  });

  it('retains unpublished reports across restart for idempotent live-event reconciliation', async () => {
    const report = await repository.append('owner', 'child', 'first', 'First', limits, now);

    assert.equal((await new KnexSubagentProgressRepository(db).listUnpublished(10))[0].report.id, report.id);
    await repository.markPublished(report.id);
    assert.deepEqual(await repository.listUnpublished(10), []);
    assert.equal(await repository.hasPending('owner', 'parent', ['child']), true);
  });
});
