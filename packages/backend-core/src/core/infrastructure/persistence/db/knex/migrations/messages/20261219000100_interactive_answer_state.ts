import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('interactive_answer_state', table => {
    table.uuid('messageId').notNullable().references('id').inTable('messages').onDelete('CASCADE');
    table.string('invocationId').notNullable();
    table.string('userId').notNullable();
    table.string('conversationId').notNullable();
    table.integer('revision').notNullable();
    table.jsonb('selections').notNullable();
    table.primary(['messageId', 'invocationId', 'userId']);
    table.foreign(['conversationId', 'userId'])
      .references(['conversationId', 'userId']).inTable('conversation_participants').onDelete('CASCADE');
    table.index(['conversationId', 'userId']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('interactive_answer_state');
}
