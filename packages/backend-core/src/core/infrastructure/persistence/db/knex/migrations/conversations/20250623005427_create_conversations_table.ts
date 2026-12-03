import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('conversations', (table) => {
    table.string('id').primary();
    table.string('title').notNullable();
    table.timestamp('createdAt').defaultTo(knex.fn.now());
    table.timestamp('lastActivityAt').defaultTo(knex.fn.now());
    table.string('lastActivityType');
    table.string('userId').notNullable();
    table.string('model').notNullable();
    table.jsonb('settings');
    table.string('source');
    table.string('sourceConversationId');
    table.jsonb('tools').nullable();

    // Assistant-specific fields
    table.string('assistantId');
    table.uuid('instructionsId').nullable()
      .references('id')
      .inTable('instructions')
      .onDelete('SET NULL');

    table.index(['userId', 'lastActivityAt'], 'conversations_user_last_activity_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('conversations');
}
