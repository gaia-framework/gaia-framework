import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_computers', table => {
    table.uuid('id').primary();
    table.string('userId').notNullable();
    table.string('name', 80).notNullable();
    table.json('placement').notNullable();
    table.string('status').notNullable();
    table.integer('revision').notNullable().defaultTo(0);
    table.integer('assignmentGeneration').notNullable().defaultTo(0);
    table.string('defaultProfileId').nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.unique(['userId', 'defaultProfileId']);
    table.index(['userId', 'id']);
  });
  await knex.schema.createTable('workspace_computer_operations', table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.string('userId').notNullable();
    table.string('action').notNullable();
    table.string('requestDigest', 64).notNullable();
    table.string('status').notNullable();
    table.integer('expectedRevision').notNullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.index(['computerId', 'status']);
  });
  await knex.schema.alterTable('workspace_runs', table => {
    table.uuid('computerId').nullable().references('id').inTable('workspace_computers');
    table.index(['computerId', 'userId', 'status']);
  });
  await knex.schema.createTable('workspace_storage_bindings', table => {
    table.uuid('id').primary();
    table.uuid('workspaceId').notNullable().unique().references('id').inTable('workspace_runs');
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.string('userId').notNullable();
    table.string('workspaceStorageRef').notNullable();
    table.string('stateStorageRef').notNullable();
    table.string('status').notNullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.index(['computerId', 'userId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [
    'workspace_computer_operations',
    'workspace_computers',
    'workspace_runs',
    'workspace_storage_bindings',
  ], async transaction => {
    if (await transaction('workspace_runs').whereNotNull('computerId').first('id')
      || await transaction('workspace_computers').first('id')) {
      throw new Error('Cannot remove Computers while persisted execution bindings exist');
    }
    await transaction.schema.dropTable('workspace_storage_bindings');
    await transaction.schema.alterTable('workspace_runs', table => {
      table.dropIndex(['computerId', 'userId', 'status']);
      table.dropColumn('computerId');
    });
    await transaction.schema.dropTable('workspace_computer_operations');
    await transaction.schema.dropTable('workspace_computers');
  });
}
