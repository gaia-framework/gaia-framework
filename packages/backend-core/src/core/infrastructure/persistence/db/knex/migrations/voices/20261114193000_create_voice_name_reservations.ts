import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // Keep in-flight names separate from saved voices; historic records remain untouched.
  await knex.schema.createTable('voice_name_reservations', (table) => {
    table.uuid('id').primary();
    table.string('userId').notNullable();
    table.string('name').notNullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.unique(['userId', 'name']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('voice_name_reservations');
}
