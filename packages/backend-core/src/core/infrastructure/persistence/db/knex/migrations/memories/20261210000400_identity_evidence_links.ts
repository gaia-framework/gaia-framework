import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.createTable('adaptive_entry_links', (t) => {
    t.uuid('entryId').notNullable().references('id').inTable('adaptive_entries').onDelete('CASCADE');
    // Keep the reference after target deletion so dependent material cannot silently become independent.
    t.uuid('targetId').notNullable();
    t.integer('targetRevision').notNullable();
    t.string('relation', 20).notNullable();
    t.primary(['entryId', 'targetId', 'relation']);
    t.index(['targetId', 'entryId']);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.dropTable('adaptive_entry_links');
}
