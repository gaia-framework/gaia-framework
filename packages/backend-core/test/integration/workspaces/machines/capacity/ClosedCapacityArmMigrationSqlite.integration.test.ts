import assert from 'node:assert/strict';
import createKnex from 'knex';
import { up, down } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261028000100_add_closed_capacity_reconciliation_arms.js';

describe('Closed capacity arm migration preserves the default SQLite profile', () => {
  it('creates no PostgreSQL-only authority on SQLite and leaves an ordinary table intact', async () => {
    const database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    try {
      await database.schema.createTable('retained_legacy_fixture', table => table.integer('value'));
      await database('retained_legacy_fixture').insert({ value: 7 });
      await up(database);
      await down(database);
      assert.equal(await database.schema.hasTable('workspace_machine_closed_capacity_arms'), false);
      assert.equal((await database('retained_legacy_fixture').first()).value, 7);
    } finally { await database.destroy(); }
  });
});
