import type { Knex } from 'knex';
import { withWorkspaceRollbackLock } from '../../withWorkspaceRollbackLock.js';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_computers', table => table.string('hostedCapacityLimit').nullable());
  await knex.schema.createTable('workspace_hosted_quota', table => {
    table.integer('id').primary();
  });
  await knex('workspace_hosted_quota').insert({ id: 1 });
  await knex.schema.createTable('workspace_hosted_allocations', table => {
    table.uuid('assignmentId').primary();
    table.uuid('computerId').notNullable().unique().references('id').inTable('workspace_computers');
    table.string('userId').notNullable().unique();
    table.string('profileRevision', 64).notNullable();
    table.integer('diskGiB').notNullable();
    table.string('state').notNullable();
    table.integer('revision').notNullable();
    table.uuid('filesystemUuid').notNullable().unique();
    table.timestamp('initializeGrantedAt').nullable();
    table.uuid('diskIdentity').nullable();
    table.uuid('nicIdentity').nullable();
    table.uuid('vmIdentity').nullable();
    table.uuid('principalId').nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
  });
  await knex.schema.alterTable('workspace_machine_enrollments', table => {
    table.uuid('hostedAssignmentId').nullable().references('assignmentId').inTable('workspace_hosted_allocations');
  });
}

export async function down(knex: Knex): Promise<void> {
  const tables = ['workspace_computers', 'workspace_hosted_allocations', 'workspace_hosted_quota', 'workspace_machine_enrollments'] as const;
  await withWorkspaceRollbackLock(knex, tables, async trx => {
    if (await trx('workspace_hosted_allocations').first('assignmentId')) {
      throw new Error('Retire hosted Computer allocations before removing their ownership and quota records');
    }

    await trx.schema.alterTable('workspace_machine_enrollments', table => table.dropColumn('hostedAssignmentId'));
    await trx.schema.dropTable('workspace_hosted_allocations');
    await trx.schema.dropTable('workspace_hosted_quota');
    await trx.schema.alterTable('workspace_computers', table => table.dropColumn('hostedCapacityLimit'));
  });
}
