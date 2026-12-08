import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('watchers', (table) => {
    table.integer('matchSequence').notNullable().defaultTo(0);
  });
  await knex.schema.createTable('watcher_match_facts', (table) => {
    table.uuid('watcherId').notNullable().references('id').inTable('watchers').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.integer('sequence').notNullable();
    table.uuid('checkId').unique().notNullable().references('id').inTable('watcher_checks').onDelete('CASCADE');
    table.integer('revision').notNullable();
    table.string('occurredAt', 24).notNullable();
    table.string('expiresAt', 24).nullable();
    table.text('scopeJson').notNullable();
    table.text('payloadJson').notNullable();
    table.primary(['watcherId', 'sequence']);
    table.index(['userId', 'watcherId', 'sequence']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('watcher_match_facts');
  await knex.schema.alterTable('watchers', (table) => table.dropColumn('matchSequence'));
}
