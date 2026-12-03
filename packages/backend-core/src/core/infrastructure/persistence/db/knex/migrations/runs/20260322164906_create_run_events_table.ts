import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable('run_events', (table) => {
    if (isPostgres) {
      table.uuid('id').primary().defaultTo(knex.raw('uuid_generate_v4()'));
      table.uuid('runId').notNullable();
    } else {
      table.uuid('id').primary();
      table.uuid('runId').notNullable();
    }
    table.integer('sequence').notNullable();
    table.string('type').notNullable();
    if (isPostgres) {
      table.jsonb('payload').notNullable();
    } else {
      table.json('payload').notNullable();
    }
    table.timestamp('createdAt').defaultTo(knex.fn.now());

    table.foreign('runId').references('id').inTable('runs').onDelete('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('run_events');
}
