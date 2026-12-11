import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('adaptive_profile_changes', (table) => {
    // Keep the reference after deletion so forgotten evidence cannot be treated as an unscoped edit.
    table.dropUnique(['entryId', 'entryRevision']);
    table.uuid('causeId').nullable();
    table.integer('causeRevision').nullable();
  });
}

export async function down(db: Knex): Promise<void> {
  // These are the additional event type introduced by this migration.
  await db('adaptive_profile_changes').where({ retired: true }).whereNotNull('causeId').delete();
  await db.schema.alterTable('adaptive_profile_changes', (table) => {
    table.dropColumns('causeId', 'causeRevision');
    table.unique(['entryId', 'entryRevision']);
  });
}
