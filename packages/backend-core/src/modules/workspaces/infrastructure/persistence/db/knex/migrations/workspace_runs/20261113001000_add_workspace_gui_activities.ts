import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

const tableName = 'workspace_gui_activities';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tableName, table => {
    table.uuid('workspaceId').notNullable().references('id').inTable('workspace_runs');
    table.integer('generation').notNullable();
    table.string('operationId', 128).notNullable();
    table.string('action', 64).notNullable();
    table.string('requestHash', 64).notNullable();
    table.primary(['workspaceId', 'generation', 'operationId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [tableName], async transaction => {
    if (await transaction(tableName).first()) throw new Error('Retained workspace activities prevent rollback');
    await transaction.schema.dropTable(tableName);
  });
}
