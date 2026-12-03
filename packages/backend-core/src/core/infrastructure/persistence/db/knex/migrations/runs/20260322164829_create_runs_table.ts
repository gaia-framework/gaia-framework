import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable('runs', (table) => {
    if (isPostgres) {
      table.uuid('id').primary().defaultTo(knex.raw('uuid_generate_v4()'));
    } else {
      table.uuid('id').primary();
    }
    table.string('conversationId').notNullable();
    table.string('triggerMessageId').notNullable();
    table.string('userId').notNullable();
    table.string('status').notNullable();
    table.string('statusDetail');
    table.string('origin').nullable();
    table.string('engineType').notNullable();
    table.string('engineExecutionId');
    table.string('resultMessageId');
    table.uuid('taskDefinitionId').nullable().index();
    table.uuid('taskExecutionId').nullable().index();
    table.uuid('deviceEventWatcherId').nullable().index();
    table.uuid('deviceEventId').nullable().index();
    table.text('errorMessage');
    table.timestamp('createdAt').defaultTo(knex.fn.now());
    table.timestamp('updatedAt').defaultTo(knex.fn.now());
    table.timestamp('completedAt');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('runs');
}
