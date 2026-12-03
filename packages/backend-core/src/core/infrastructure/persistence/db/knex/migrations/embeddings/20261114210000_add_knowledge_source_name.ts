import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('embeddings', table => {
    table.string('sourceName', 255).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('embeddings', table => {
    table.dropColumn('sourceName');
  });
}
