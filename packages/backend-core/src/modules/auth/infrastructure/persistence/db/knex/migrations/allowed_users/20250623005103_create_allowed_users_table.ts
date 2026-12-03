import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('allowed_users', (table) => {
    table.string('id').primary();
    table.string('email').notNullable().unique();
    table.string('addedBy');
    table.timestamp('addedAt').notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('allowed_users');
}
