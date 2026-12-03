import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable('security_events', (table) => {
    table.string('id').primary();
    table.string('userId').nullable();
    table.string('eventType').notNullable();
    table.string('severity').notNullable();
    table.string('outcome').notNullable();
    table.specificType('ip', isPostgres ? 'inet' : 'varchar(255)').nullable();
    table.text('userAgent').nullable();
    table.text('metadata').nullable();
    table.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index(['userId']);
    table.index(['eventType']);
    table.index(['createdAt']);
    table.index(['ip']);
  });

  await knex.schema.alterTable('security_events', (table) => {
    table.foreign('userId').references('id').inTable('users').onDelete('SET NULL');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('security_events');
}