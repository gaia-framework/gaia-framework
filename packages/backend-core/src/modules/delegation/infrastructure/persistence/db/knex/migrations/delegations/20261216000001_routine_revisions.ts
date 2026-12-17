import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.createTable('delegation_routine_revisions', (t) => {
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('destination', 80).notNullable();
    t.string('routineId', 36).notNullable();
    t.integer('version').notNullable();
    t.text('body', 'longtext').notNullable();
    t.primary(['userId', 'destination', 'routineId', 'version']);
  });
}
export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_routine_revisions');
}
