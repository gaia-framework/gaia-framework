import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('integration_desk', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('id', 36).notNullable();
    table.integer('revision').notNullable();
    table.string('status').notNullable();
    table.string('kind').notNullable();
    table.string('expiresAt').notNullable();
    table.string('updatedAt').notNullable();
    table.text('payload').notNullable();
    table.primary(['userId', 'id']);
    table.index(['userId', 'updatedAt']);
    table.index(['expiresAt']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('integration_desk');
}
