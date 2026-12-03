import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import { down, up } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261127000100_add_workspace_pool_admission.js';
import { expectRollbackToWaitForWriter } from './support/workspaceRollbackConcurrency.js';

const connection = process.env.GAIA_POOL_TEST_POSTGRES_URL;
(connection ? describe : describe.skip)('Concurrent workspace pool migration rollback', () => {
  let admin: Knex, db: Knex;
  const schema = 'workspace_rollback_test_' + randomUUID().replaceAll('-', '');

  before(async () => {
    admin = knex({ client: 'pg', connection });
    await admin.schema.createSchema(schema);
    db = knex({ client: 'pg', connection, searchPath: [schema], pool: { min: 0, max: 2 } });
    await db.schema.createTable('workspace_computers', table => {
      table.uuid('id').primary();
      table.string('status');
      table.json('placement');
    });
    await db.schema.createTable('workspace_runs', table => {
      table.uuid('id').primary();
      table.string('runnerProvider');
      table.string('status');
    });
    await up(db);
  });

  after(async () => {
    await db?.destroy();
    if (admin) {
      try { await admin.schema.dropSchemaIfExists(schema, true); }
      finally { await admin.destroy(); }
    }
  });

  it('keeps admission schema for a pool-backed Computer committed during rollback', async () => {
    const id = randomUUID();
    await expectRollbackToWaitForWriter(db, {
      table: 'workspace_computers',
      write: async trx => trx('workspace_computers').insert({ id, status: 'stopped', placement: { provider: 'kubernetes' } }),
      down, refusal: /delete their pool-backed Computers/,
    });
    assert.equal((await db('workspace_computers').where({ id }).first('status'))?.status, 'stopped');
    assert.equal(await db.schema.hasTable('workspace_pool_admissions'), true);
    assert.equal(await db.schema.hasColumn('workspace_runs', 'poolStoragePrepared'), true);

    await db('workspace_computers').where({ id }).update({ status: 'deleted' });
    await down(db);
    assert.equal(await db.schema.hasTable('workspace_pool_admissions'), false);
    assert.equal(await db.schema.hasColumn('workspace_runs', 'poolStoragePrepared'), false);
  });
});
