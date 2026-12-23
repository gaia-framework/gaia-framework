import type { Knex } from 'knex';

const tableName = 'conversation_answer_sources';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('runs', table => table.index('resultMessageId', 'runs_answer_message'));
  await db.schema.createTable(tableName, table => {
    table.uuid('runId').notNullable().references('id').inTable('runs').onDelete('CASCADE');
    table.uuid('messageId').notNullable().references('id').inTable('messages').onDelete('CASCADE');
    table.string('contentHash', 64).notNullable();
    table.string('scopeHash', 64).notNullable();
    table.uuid('lastMessageId').notNullable();
    table.timestamp('observedAt').notNullable().defaultTo(db.fn.now());
    table.primary(['runId', 'messageId']);
    table.index(['messageId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('runs', table => table.dropIndex('resultMessageId', 'runs_answer_message'));
  await db.schema.dropTable(tableName);
}
