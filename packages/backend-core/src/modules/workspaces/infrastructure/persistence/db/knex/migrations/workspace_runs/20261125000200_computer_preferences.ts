import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('workspace_computer_preferences', table => {
    table.string('userId').notNullable();
    table.string('scope').notNullable();
    table.uuid('computerId').notNullable().references('id').inTable('workspace_computers').onDelete('CASCADE');
    table.primary(['userId', 'scope']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('workspace_computer_preferences');
}
