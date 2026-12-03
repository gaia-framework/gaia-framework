import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('subagent_reports', table => {
    table.uuid('id').primary();
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.string('subagentId').notNullable().references('id').inTable('subagents').onDelete('CASCADE');
    table.uuid('childRunId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.uuid('parentRunId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('invocationId', 255).notNullable();
    table.integer('sequence').notNullable();
    table.text('message').notNullable();
    table.string('deliveredBy', 255).nullable();
    table.boolean('published').notNullable().defaultTo(false);
    table.timestamp('createdAt', { useTz: true }).notNullable();
    table.unique(['childRunId', 'invocationId']);
    table.unique(['childRunId', 'sequence']);
    table.index(['userId', 'parentRunId', 'deliveredBy']);
  });
  await knex.schema.createTable('subagent_report_receipts', table => {
    table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    table.uuid('parentRunId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('receiptId', 255).notNullable();
    table.json('reportIds').notNullable();
    table.primary(['parentRunId', 'receiptId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('subagent_report_receipts');
  await knex.schema.dropTableIfExists('subagent_reports');
}
