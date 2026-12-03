import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_execution_machines', table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.string('userId').notNullable();
    table.integer('assignmentGeneration').notNullable();
    table.integer('credentialEpoch').notNullable();
    table.string('publicKey', 128).notNullable().unique();
    table.string('architecture', 32).notNullable();
    table.string('agentVersion', 80).notNullable();
    table.string('status', 32).notNullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('revokedAt').nullable();
    table.string('revokedByUserId').nullable();
    table.unique(['computerId', 'assignmentGeneration']);
    table.index(['computerId', 'status']);
  });
  await knex.schema.createTable('workspace_machine_enrollments', table => {
    table.uuid('id').primary();
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers');
    table.string('userId').notNullable();
    table.string('operatorUserId').notNullable();
    table.string('tokenHash', 64).notNullable().unique();
    table.timestamp('createdAt').notNullable();
    table.timestamp('expiresAt').notNullable();
    table.timestamp('usedAt').nullable();
    table.uuid('machineId').nullable().references('id').inTable('workspace_execution_machines');
  });
  await knex.schema.createTable('workspace_machine_credentials', table => {
    table.uuid('id').primary();
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.integer('credentialEpoch').notNullable();
    table.string('tokenHash', 64).notNullable().unique();
    table.timestamp('createdAt').notNullable();
    table.timestamp('expiresAt').notNullable();
    table.index(['machineId', 'credentialEpoch', 'expiresAt']);
  });
  await knex.schema.createTable('workspace_machine_identity_events', table => {
    table.uuid('id').primary();
    table.uuid('machineId').notNullable().references('id').inTable('workspace_execution_machines');
    table.string('kind', 32).notNullable();
    table.integer('credentialEpoch').notNullable();
    table.string('previousPublicKey', 128).nullable();
    table.string('publicKey', 128).notNullable();
    table.string('operatorUserId').nullable();
    table.timestamp('createdAt').notNullable();
    table.index(['machineId', 'createdAt']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await withWorkspaceRollbackLock(knex, [
    'workspace_execution_machines',
    'workspace_machine_credentials',
    'workspace_machine_enrollments',
    'workspace_machine_identity_events',
  ], async transaction => {
    if (await transaction('workspace_execution_machines').first('id') || await transaction('workspace_machine_enrollments').first('id')) {
      throw new Error('Cannot remove persisted machine authority or enrollment records');
    }
    await transaction.schema.dropTable('workspace_machine_identity_events');
    await transaction.schema.dropTable('workspace_machine_credentials');
    await transaction.schema.dropTable('workspace_machine_enrollments');
    await transaction.schema.dropTable('workspace_execution_machines');
  });
}
