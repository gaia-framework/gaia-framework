import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_machine_connection_heads', table => {
    table.uuid('machineId').primary().references('id').inTable('workspace_execution_machines');
    table.bigInteger('generation').notNullable();
    table.uuid('connectionId').nullable();
  });
  await knex.schema.createTable('workspace_machine_connections', table => {
    table.uuid('connectionId').primary();
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.bigInteger('generation').notNullable();
    table.integer('credentialEpoch').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('expiresAt').notNullable();
    table.timestamp('closedAt').nullable();
    table.timestamp('observedAt').nullable();
    table.boolean('storageReady').notNullable().defaultTo(false);
    table.integer('availableCpuMillis').nullable();
    table.bigInteger('availableMemoryBytes').nullable();
    table.unique(['machineId', 'generation']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_machine_connection_heads', 'workspace_machine_connections'], async transaction => {
    if (await transaction('workspace_machine_connections').first('connectionId') || await transaction('workspace_machine_connection_heads').first('machineId')) {
      throw new Error('Cannot remove persisted machine connection fences');
    }
    await transaction.schema.dropTable('workspace_machine_connections');
    await transaction.schema.dropTable('workspace_machine_connection_heads');
  });
}
