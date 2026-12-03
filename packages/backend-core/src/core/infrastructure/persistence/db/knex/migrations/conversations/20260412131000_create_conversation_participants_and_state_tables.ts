import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('conversation_participants', (table) => {
    table.string('conversationId').notNullable();
    table.string('userId').notNullable();
    table.enu('participantType', ['user']).notNullable().defaultTo('user');
    table.string('role').notNullable().defaultTo('owner');
    table.timestamp('joinedAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.primary(['conversationId', 'userId']);
    table.foreign('conversationId').references('id').inTable('conversations').onDelete('CASCADE');
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
    table.index(['userId'], 'conversation_participants_user_idx');
  });

  await knex.schema.createTable('conversation_participant_state', (table) => {
    table.string('conversationId').notNullable();
    table.string('userId').notNullable();
    table.bigInteger('summaryVersion').notNullable().defaultTo(0);
    table.bigInteger('lastReadMessageSequence').nullable();
    table.timestamp('lastReadAt').nullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.primary(['conversationId', 'userId']);
    table.foreign(['conversationId', 'userId']).references(['conversationId', 'userId']).inTable('conversation_participants').onDelete('CASCADE');
    table.foreign('userId').references('id').inTable('users').onDelete('CASCADE');
    table.index(['userId'], 'conversation_participant_state_user_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('conversation_participant_state');
  await knex.schema.dropTableIfExists('conversation_participants');
}