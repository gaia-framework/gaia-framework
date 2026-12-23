import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('conversation_participant_state', table => {
    table.timestamp('pinnedAt').nullable();
    table.integer('pinRevision').notNullable().defaultTo(0);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('conversation_participant_state', table => {
    table.dropColumns('pinnedAt', 'pinRevision');
  });
}
