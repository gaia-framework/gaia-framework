import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('messages', (table) => {
    table.uuid('id').primary();
    table.bigInteger('sequence').nullable();
    table.string('role').notNullable();
    table.jsonb('content').notNullable();
    table.timestamp('timestamp').defaultTo(knex.fn.now());
    table.string('conversationId').nullable();
    table.string('realtimeSessionId').nullable();
    table.string('realtimeTurnId').nullable();
    table.string('realtimeEntryId').nullable();
    table.string('realtimeTimelineItemId').nullable();
    table.string('realtimeContentItemId').nullable();
    table.unique(['conversationId', 'sequence'], { indexName: 'messages_conversation_sequence_unique' });
    table.unique(['conversationId', 'realtimeEntryId'], { indexName: 'messages_conversation_realtime_entry_unique' });
    table.index(['conversationId', 'sequence'], 'messages_conversation_sequence_idx');
    table.index(['conversationId', 'role', 'timestamp'], 'messages_conversation_role_timestamp_idx');
    table.index(['realtimeSessionId'], 'messages_realtime_session_idx');
    table.index(['realtimeTurnId'], 'messages_realtime_turn_idx');
    table.index(['realtimeEntryId'], 'messages_realtime_entry_idx');
    table.index(['realtimeTimelineItemId'], 'messages_realtime_timeline_item_idx');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('messages');
}
