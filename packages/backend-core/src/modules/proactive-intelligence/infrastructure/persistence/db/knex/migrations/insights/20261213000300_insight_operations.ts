import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.createTable('insight_reviews', (t) => {
    t.string('userId').primary().references('userId').inTable('insight_accounts').onDelete('CASCADE');
    t.uuid('id').notNullable();
    t.integer('revision').notNullable();
    t.string('projectId');
    t.string('assistantId');
    t.bigInteger('expires').notNullable().index();
    t.text('ids').notNullable();
  });
  await db.schema.createTable('insight_imports', (t) => {
    t.string('userId').references('userId').inTable('insight_accounts').onDelete('CASCADE');
    t.string('id', 64).notNullable();
    t.string('source').notNullable();
    t.string('projectId');
    t.string('assistantId');
    t.bigInteger('expires').notNullable().index();
    t.primary(['userId', 'id']);
  });
  await db.schema.createTable('insight_diagnostics', (t) => {
    t.string('userId').primary().references('userId').inTable('insight_accounts').onDelete('CASCADE');
    t.bigInteger('lastSweepAt');
    t.text('sources').notNullable();
  });
}

export async function down(db: Knex) {
  for (const table of ['insight_diagnostics', 'insight_imports', 'insight_reviews'])
    await db.schema.dropTableIfExists(table);
}
