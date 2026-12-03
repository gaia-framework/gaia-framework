import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_machine_operations', table => {
    table.uuid('id').primary();
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.uuid('workspaceId').notNullable().references('id').inTable('workspace_runs');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.integer('workspaceGeneration').notNullable();
    table.string('requestDigest', 64).notNullable();
    table.json('operation').notNullable();
    table.text('protectedAuthority').nullable();
    table.string('state', 32).notNullable();
    table.string('code', 80).nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.index(['workspaceId', 'workspaceGeneration']);
    table.index(['machineId', 'state']);
  });
  await knex.schema.createTable('workspace_machine_routed_invocations', table => {
    table.string('invocationId', 160).primary();
    table.string('targetId', 160).notNullable().index();
    table.string('action', 160).notNullable();
    table.string('idempotencyKey', 160).notNullable().unique();
    table.string('requestHash', 64).notNullable();
    table.string('resultHash', 64);
    table.bigInteger('ownerGeneration').notNullable();
    table.string('status', 40).notNullable().index();
    table.string('sanitizedErrorCode', 120);
    table.timestamp('deadlineAt').notNullable().index();
    table.timestamp('completedAt');
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, ['workspace_machine_operations', 'workspace_machine_routed_invocations'], async transaction => {
    if (await transaction('workspace_machine_operations').first('id') || await transaction('workspace_machine_routed_invocations').first('invocationId')) {
      throw new Error('Cannot remove persisted machine workspace operations or routing evidence');
    }
    await transaction.schema.dropTable('workspace_machine_routed_invocations');
    await transaction.schema.dropTable('workspace_machine_operations');
  });
}
