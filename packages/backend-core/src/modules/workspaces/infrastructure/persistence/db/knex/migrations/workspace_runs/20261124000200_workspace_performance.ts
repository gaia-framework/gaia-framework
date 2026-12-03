import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_connections', table => table.json('workspacePerformance').nullable());
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('workspace_machine_connections', table => table.dropColumn('workspacePerformance'));
}
