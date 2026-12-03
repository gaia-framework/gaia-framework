import assert from 'node:assert/strict';
import createKnex from 'knex';
import { up, down } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';

describe('Workspace placement migration', () => {
  it('preserves existing identities and refuses destructive rollback after placement', async () => {
    const knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    try {
      await knex.schema.createTable('workspace_runs', table => {
        table.string('id').primary();
        table.string('storageId');
      });
      await knex('workspace_runs').insert({ id: 'original', storageId: 'gaia-workspace-original' });
      await up(knex);
      assert.deepEqual(await knex('workspace_runs').first(), { id: 'original', storageId: 'gaia-workspace-original', placement: null });
      await down(knex);
      assert.equal(await knex.schema.hasColumn('workspace_runs', 'placement'), false);
      await up(knex);
      await knex('workspace_runs').where({ id: 'original' }).update({ placement: JSON.stringify({ profileId: 'saved', profileRevision: 'one', provider: 'docker' }) });
      await assert.rejects(down(knex), /Cannot remove workspace placements/);
      assert.equal(await knex.schema.hasColumn('workspace_runs', 'placement'), true);
      assert.equal((await knex('workspace_runs').first()).storageId, 'gaia-workspace-original');
    } finally {
      await knex.destroy();
    }
  });
});
