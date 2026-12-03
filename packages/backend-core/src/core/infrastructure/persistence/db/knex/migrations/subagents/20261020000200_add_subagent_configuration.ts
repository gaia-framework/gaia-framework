import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('conversations', table => {
    table.string('purpose').notNullable().defaultTo('chat');
    table.json('delegation').nullable();
  });

  await knex.schema.alterTable('assistants', table => {
    table.json('delegation').nullable();
  });

  await knex.schema.alterTable('runs', table => {
    table.string('subagentId').nullable().index();
    table.uuid('parentRunId').nullable().index();
    table.uuid('rootRunId').nullable().index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('runs', table => {
    table.dropIndex('subagentId');
    table.dropIndex('parentRunId');
    table.dropIndex('rootRunId');
  });
  // Native drops preserve referencing rows inside a migration transaction. Knex's
  // SQLite table reconstruction would cascade Run/Conversation history or clear links.
  for (const [table, columns] of [
    ['runs', ['subagentId', 'parentRunId', 'rootRunId']],
    ['assistants', ['delegation']],
    ['conversations', ['purpose', 'delegation']],
  ] as const) {
    for (const column of columns) await knex.raw('ALTER TABLE ?? DROP COLUMN ??', [table, column]);
  }
}
