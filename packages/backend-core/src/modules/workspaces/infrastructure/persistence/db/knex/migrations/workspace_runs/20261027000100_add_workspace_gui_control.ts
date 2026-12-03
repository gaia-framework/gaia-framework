import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

const tableName = 'workspace_gui_controls';

/** No existing workspace gains GUI capability or a controller through this migration. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tableName, table => {
    table.uuid('workspaceId').primary().references('id').inTable('workspace_runs');
    table.string('userId').notNullable();
    table.uuid('parentRunId').notNullable();
    table.integer('generation').notNullable();
    table.integer('revision').notNullable();
    table.json('document').notNullable();
    table.check('generation > 0 AND revision > 0');
  });
}

/** Removing durable epochs could revive a stale caller; rollback requires an empty authority table. */
export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [tableName], async transaction => {
    if (await transaction(tableName).first()) throw new Error('Cannot remove retained Workspace GUI control authority');
    await transaction.schema.dropTable(tableName);
  });
}
