import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('insight_items', (t) => {
    t.string('reviewedDigest', 64);
  });
  await db.schema.createTable('insight_visits', (t) => {
    t.string('userId').notNullable().references('userId').inTable('insight_accounts').onDelete('CASCADE');
    t.string('scope', 64).notNullable();
    t.bigInteger('at').notNullable();
    t.primary(['userId', 'scope']);
  });
  // No source text, remote identifiers or raw excerpts survive withdrawal.
  await db.schema.createTable('insight_dependencies', (t) => {
    t.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
    t.string('binding', 64).notNullable().index();
    t.primary(['itemId', 'binding']);
  });
  await db.schema.createTable('insight_revisions', (t) => {
    t.uuid('itemId').notNullable().references('id').inTable('insight_items').onDelete('CASCADE');
    t.integer('revision').notNullable();
    t.bigInteger('at').notNullable();
    t.string('reason', 32).notNullable();
    t.primary(['itemId', 'revision']);
  });
}

export async function down(db: Knex) {
  for (const table of ['insight_revisions', 'insight_dependencies', 'insight_visits'])
    await db.schema.dropTableIfExists(table);
  await db.schema.alterTable('insight_items', (t) => t.dropColumn('reviewedDigest'));
}
