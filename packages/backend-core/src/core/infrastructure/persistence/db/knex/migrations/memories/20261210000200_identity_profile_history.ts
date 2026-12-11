import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_shared_lessons', (t) => {
    t.uuid('entryId').primary().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    t.uuid('originalId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    t.integer('originalRevision').notNullable();
    t.uuid('recipientId').notNullable().references('id').inTable('adaptive_identities').onDelete('CASCADE');
    t.unique(['originalId', 'originalRevision', 'recipientId']);
  });
  await db.schema.createTable('adaptive_profile_changes', (t) => {
    t.uuid('id').primary();
    t.uuid('entryId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    t.integer('entryRevision').notNullable();
    t.boolean('retired').notNullable();
    t.bigInteger('recordedAt').notNullable();
    t.unique(['entryId', 'entryRevision']);
    t.index(['recordedAt', 'id']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('adaptive_profile_changes');
  await db.schema.dropTable('adaptive_shared_lessons');
}
