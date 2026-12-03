import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('realtime_sessions', (table) => {
    table.string('id').primary();
    table.string('conversationId').notNullable();
    table.string('userId').nullable();
    table.string('provider').notNullable();
    table.string('providerSessionId').nullable();
    table.string('model').nullable();
    table.string('voice').nullable();
    table.string('status').notNullable().defaultTo('active');
    table.timestamp('startedAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('endedAt').nullable();
    table.timestamp('lastEventAt').nullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.index(['conversationId', 'startedAt'], 'realtime_sessions_conversation_started_idx');
    table.index(['userId', 'status'], 'realtime_sessions_user_status_idx');
  });

  await knex.schema.createTable('realtime_turns', (table) => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('id').inTable('realtime_sessions').onDelete('CASCADE');
    table.string('conversationId').notNullable();
    table.string('openedByEntryId').nullable();
    table.string('openedByTimelineItemId').nullable();
    table.string('status').notNullable().defaultTo('open');
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('completedAt').nullable();
    table.index(['sessionId', 'createdAt'], 'realtime_turns_session_created_idx');
    table.index(['conversationId', 'createdAt'], 'realtime_turns_conversation_created_idx');
  });

  await knex.schema.createTable('realtime_entries', (table) => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('id').inTable('realtime_sessions').onDelete('CASCADE');
    table.string('conversationId').notNullable();
    table.string('turnId').nullable().references('id').inTable('realtime_turns').onDelete('SET NULL');
    table.string('role').notNullable();
    table.string('status').notNullable().defaultTo('open');
    table.bigInteger('entryIndex').notNullable();
    table.string('previousEntryId').nullable();
    table.uuid('messageId').nullable();
    table.jsonb('content').notNullable().defaultTo('[]');
    table.string('firstTimelineItemId').nullable();
    table.string('lastTimelineItemId').nullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('completedAt').nullable();
    table.unique(['sessionId', 'entryIndex'], { indexName: 'realtime_entries_session_index_unique' });
    table.index(['conversationId', 'entryIndex'], 'realtime_entries_conversation_index_idx');
    table.index(['turnId', 'entryIndex'], 'realtime_entries_turn_index_idx');
  });

  await knex.schema.createTable('realtime_timeline_items', (table) => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('id').inTable('realtime_sessions').onDelete('CASCADE');
    table.string('conversationId').notNullable();
    table.string('turnId').nullable().references('id').inTable('realtime_turns').onDelete('SET NULL');
    table.string('entryId').nullable().references('id').inTable('realtime_entries').onDelete('SET NULL');
    table.string('providerItemId').nullable();
    table.string('providerPreviousItemId').nullable();
    table.string('previousItemId').nullable();
    table.string('parentItemId').nullable();
    table.string('role').nullable();
    table.string('kind').notNullable();
    table.string('status').notNullable();
    table.boolean('visible').notNullable().defaultTo(true);
    table.jsonb('content').notNullable().defaultTo('[]');
    table.string('contentItemId').nullable();
    table.string('providerResponseId').nullable();
    table.integer('providerOutputIndex').nullable();
    table.bigInteger('receivedSequence').nullable();
    table.timestamp('createdAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updatedAt').notNullable().defaultTo(knex.fn.now());
    table.timestamp('completedAt').nullable();
    table.index(['sessionId', 'receivedSequence'], 'realtime_timeline_session_sequence_idx');
    table.index(['conversationId', 'createdAt'], 'realtime_timeline_conversation_created_idx');
    table.index(['entryId', 'receivedSequence'], 'realtime_timeline_entry_sequence_idx');
    table.index(['providerItemId'], 'realtime_timeline_provider_item_idx');
    table.index(['previousItemId'], 'realtime_timeline_previous_item_idx');
  });

  await knex.schema.createTable('realtime_provider_events', (table) => {
    table.string('id').primary();
    table.string('sessionId').notNullable().references('id').inTable('realtime_sessions').onDelete('CASCADE');
    table.string('conversationId').notNullable();
    table.string('provider').notNullable();
    table.string('providerEventId').nullable();
    table.string('providerItemId').nullable();
    table.string('providerResponseId').nullable();
    table.string('type').notNullable();
    table.jsonb('payload').notNullable();
    table.bigInteger('receivedSequence').nullable();
    table.timestamp('receivedAt').notNullable().defaultTo(knex.fn.now());
    table.index(['sessionId', 'receivedSequence'], 'realtime_provider_events_session_sequence_idx');
    table.index(['conversationId', 'receivedAt'], 'realtime_provider_events_conversation_received_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('realtime_provider_events');
  await knex.schema.dropTableIfExists('realtime_timeline_items');
  await knex.schema.dropTableIfExists('realtime_entries');
  await knex.schema.dropTableIfExists('realtime_turns');
  await knex.schema.dropTableIfExists('realtime_sessions');
}
