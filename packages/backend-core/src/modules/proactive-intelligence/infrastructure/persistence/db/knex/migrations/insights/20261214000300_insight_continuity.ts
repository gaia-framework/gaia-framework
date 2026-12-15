import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('insight_accounts', (t) => {
    t.text('continuity');
  });
  await db.schema.createTable('insight_learning', (t) => {
    t.uuid('id').primary().references('id').inTable('insight_items').onDelete('CASCADE');
    t.string('userId').notNullable().references('userId').inTable('insight_accounts').onDelete('CASCADE');
    t.string('projectId');
    t.string('assistantId');
    t.string('source', 160).notNullable();
    t.string('kind', 32).notNullable();
    t.string('reason', 32).notNullable();
    t.boolean('ranked').notNullable();
    t.boolean('journal').notNullable().defaultTo(false);
    t.bigInteger('at').notNullable();
    t.bigInteger('expires').notNullable().index();
    t.bigInteger('reviewedAt');
    t.index(['userId', 'at']);
  });
}
export async function down(db: Knex) {
  await db.schema.dropTable('insight_learning');
  await db.raw('ALTER TABLE insight_accounts DROP COLUMN "continuity"');
}
