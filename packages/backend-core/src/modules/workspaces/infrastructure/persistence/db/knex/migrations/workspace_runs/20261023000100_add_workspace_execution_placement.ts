import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_runs', table => { table.json('placement').nullable(); });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_runs'], async transaction => {
    const used = await transaction('workspace_runs').whereNotNull('placement').first('id');
    if (used) throw new Error('Cannot remove workspace placements while retained workspaces depend on them');
    await transaction.schema.alterTable('workspace_runs', table => { table.dropColumn('placement'); });
  });
}
