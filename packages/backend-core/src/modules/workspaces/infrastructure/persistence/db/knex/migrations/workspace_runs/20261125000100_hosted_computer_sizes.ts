import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_hosted_allocations', table => table.dropUnique(['userId']));
}

export async function down(knex: Knex): Promise<void> {
  // An installation with multiple retained Computers per owner must keep its assignments.
  await knex.schema.alterTable('workspace_hosted_allocations', table => table.unique(['userId']));
}
