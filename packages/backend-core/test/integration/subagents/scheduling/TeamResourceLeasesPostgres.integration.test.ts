import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { up, down } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261224000200_team_continuity.js';
import { acquireClaims, refreshClaims, verifyClaims } from '../../../../src/core/infrastructure/persistence/repositories/subagents/TeamResourceLeases.js';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.ts';

describe('Team resource leases across PostgreSQL workers', function () {
  this.timeout(120_000);
  let resources: Awaited<ReturnType<typeof startSubagentDistributedResources>>;
  let db: Knex;
  const userId = 'owner';
  const tasks = [0, 1].map(() => ({ rootRunId: randomUUID(), childRunId: randomUUID() }));
  const task = { key: 'test', role: 'author', instructions: 'Write', acceptance: 'Saved', dependsOn: [], resources: ['file'] };

  before(async function () {
    if (process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();
    resources = await startSubagentDistributedResources();
    const env = resources.environment;
    db = createKnex({ client: 'pg', connection: { host: env.POSTGRES_DATABASE_URL, port: Number(env.POSTGRES_PORT),
      user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD, database: env.POSTGRES_DATABASE_NAME } });
    await db.schema.createTable('users', t => t.string('id').primary());
    await db.schema.createTable('runs', t => {
      t.uuid('id').primary(); t.string('userId').references('id').inTable('users');
      t.uuid('parentRunId'); t.string('status'); t.timestamp('cancelRequestedAt');
    });
    await db.schema.createTable('subagent_boards', t => { t.uuid('rootRunId').primary(); t.string('userId'); });
    await db.schema.createTable('subagent_roots', t => { t.uuid('rootRunId').primary(); t.bigInteger('deadlineAt'); });
    await up(db);
    await db('users').insert({ id: userId });
    for (const { rootRunId } of tasks) {
      await db('runs').insert({ id: rootRunId, userId, status: 'running' });
      await db('subagent_boards').insert({ rootRunId, userId });
      await db('subagent_roots').insert({ rootRunId });
    }
  });

  after(async () => {
    await db?.destroy();
    await resources?.close();
  });

  it('serializes concurrent admissions after their foreign key checks and fences the expired winner', async () => {
    const now = Date.now();
    const writers = await Promise.all(tasks.map(() => db.transaction()));
    try {
      // Both workers have already inserted a child and hold a key-share lock on the owner.
      await Promise.all(writers.map((trx, i) => trx('runs').insert({
        id: tasks[i].childRunId, userId, parentRunId: tasks[i].rootRunId, status: 'running',
      })));
      const results = await Promise.allSettled(writers.map(async (trx, i) => {
        try {
          await acquireClaims(trx, { userId, rootRunId: tasks[i].rootRunId }, tasks[i].childRunId, task, now);
          await trx.commit();
        } catch (error) {
          await trx.rollback();
          throw error;
        }
      }));
      const winner = results.findIndex(result => result.status === 'fulfilled');
      assert.notEqual(winner, -1);
      const other = results[1 - winner];
      assert(other.status === 'rejected');
      assert.equal(other.reason.code, 'team_resource_busy');
      const active = tasks[winner];
      const next = tasks[1 - winner];
      await refreshClaims(db, now + 65_000);
      await verifyClaims(db, userId, active.childRunId, 1, now + 121_000);
      await db.transaction(async trx => {
        await trx('runs').insert({ id: next.childRunId, userId, parentRunId: next.rootRunId, status: 'running' });
        await acquireClaims(trx, { userId, rootRunId: next.rootRunId }, next.childRunId, task, now + 245_000);
      });
      await assert.rejects(verifyClaims(db, userId, active.childRunId, 1, now + 246_000), { code: 'team_resource_lost' });
      await down(db);
    } finally {
      for (const trx of writers) if (!trx.isCompleted()) await trx.rollback();
    }
  });
});
