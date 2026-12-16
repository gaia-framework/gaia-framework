import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.createTable('delegation_continuity', (t) => {
    t.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('destination', 80).notNullable();
    t.integer('revision').notNullable();
    t.text('body', 'longtext').notNullable();
    t.primary(['userId', 'destination']);
  });
}
export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_continuity');
}
