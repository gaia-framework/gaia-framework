import type { Knex } from 'knex';
export async function up(db: Knex) {
  await db.schema.createTable('delegation_spoken_offers', (t) => {
    t.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
    t.uuid('offerId').notNullable();
    t.string('seal', 64).notNullable();
    t.bigInteger('expires').notNullable();
  });
}
export async function down(db: Knex) {
  await db.schema.dropTableIfExists('delegation_spoken_offers');
}
