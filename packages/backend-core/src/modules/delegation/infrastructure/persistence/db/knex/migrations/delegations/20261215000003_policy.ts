import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.createTable('delegation_policy', (t) => {
    t.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    t.integer('revision').notNullable();
    t.boolean('frozen').notNullable();
  });
}
export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_policy');
}
