import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasColumn('messages', 'webSources')) await knex.schema.alterTable('messages', table => {
    if (knex.client.config.client === 'pg') table.jsonb('webSources').nullable();
    else table.json('webSources').nullable();
  });

  if (!await knex.schema.hasTable('web_retrieval_operations')) await knex.schema.createTable('web_retrieval_operations', table => {
    table.string('toolInvocationId').primary().references('id').inTable('tool_invocations').onDelete('CASCADE');
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.string('userId').notNullable();
    table.string('conversationId').notNullable();
    table.string('operation').notNullable();
    table.string('requestHash', 64).notNullable();
    table.string('status').notNullable();
    table.integer('claimVersion').notNullable();
    table.integer('attemptOrdinal').notNullable();
    table.boolean('fallbackEligible').notNullable().defaultTo(false);
    table.text('result').nullable();
    table.timestamp('createdAt').notNullable();
    table.timestamp('updatedAt').notNullable();
    table.index(['runId', 'status']);
  });

  if (!await knex.schema.hasTable('web_retrieval_attempts')) await knex.schema.createTable('web_retrieval_attempts', table => {
    table.string('toolInvocationId').notNullable().references('toolInvocationId').inTable('web_retrieval_operations').onDelete('CASCADE');
    table.integer('attemptOrdinal').notNullable();
    table.string('provider').notNullable();
    table.decimal('estimatedCostUsd', 18, 8).nullable();
    table.primary(['toolInvocationId', 'attemptOrdinal']);
    table.integer('claimVersion').notNullable();
    table.string('status').notNullable();
    table.timestamp('dispatchedAt').nullable();
    table.timestamp('completedAt').nullable();
  });

  if (!await knex.schema.hasTable('web_captures')) await knex.schema.createTable('web_captures', table => {
    table.string('id').primary();
    // Captures outlive Run retention when an answer pins them.
    table.uuid('runId').notNullable();
    table.string('toolInvocationId').notNullable();
    table.string('userId').notNullable();
    table.string('conversationId').notNullable().references('id').inTable('conversations').onDelete('CASCADE');
    table.text('capture').notNullable();
    table.timestamp('expiresAt').nullable();
    table.index(['userId', 'conversationId', 'runId']);
    table.index(['expiresAt']);
  });

  if (!await knex.schema.hasTable('web_capture_references')) await knex.schema.createTable('web_capture_references', table => {
    table.string('captureId').notNullable().references('id').inTable('web_captures').onDelete('CASCADE');
    table.uuid('messageId').notNullable().references('id').inTable('messages').onDelete('CASCADE');
    table.primary(['captureId', 'messageId']);
  });

  if (!await knex.schema.hasTable('web_capture_reads')) await knex.schema.createTable('web_capture_reads', table => {
    table.string('captureId').notNullable().references('id').inTable('web_captures').onDelete('CASCADE');
    table.string('toolInvocationId').notNullable().references('id').inTable('tool_invocations').onDelete('CASCADE');
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.primary(['captureId', 'toolInvocationId']);
    table.index(['runId']);
  });
}

export async function down(_knex: Knex): Promise<void> {
  // Reader rollback must preserve evidence and references used by written answers.
}
