import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable('tool_invocations', (table) => {
    table.string('id').primary();
    table.uuid('runId').notNullable();
    table.string('conversationId').nullable();
    table.uuid('messageId').nullable();
    table.string('contentItemId').nullable();
    table.string('toolId').notNullable();
    table.string('functionName').notNullable();
    table.string('status').notNullable();

    if (isPostgres) {
      table.jsonb('displayArguments').nullable();
      table.jsonb('displayResult').nullable();
      table.jsonb('providerRefs').nullable();
    } else {
      table.json('displayArguments').nullable();
      table.json('displayResult').nullable();
      table.json('providerRefs').nullable();
    }

    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());

    table.foreign('runId').references('id').inTable('runs').onDelete('CASCADE');
    table.foreign('conversationId').references('id').inTable('conversations').onDelete('SET NULL');
    table.foreign('messageId').references('id').inTable('messages').onDelete('SET NULL');

    table.index(['runId', 'createdAt'], 'tool_invocations_run_created_idx');
    table.index(['conversationId', 'createdAt'], 'tool_invocations_conversation_created_idx');
    table.index(['status', 'updatedAt'], 'tool_invocations_status_updated_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('tool_invocations');
}