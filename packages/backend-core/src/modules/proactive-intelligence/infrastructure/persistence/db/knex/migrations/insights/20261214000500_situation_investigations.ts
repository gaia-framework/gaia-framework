import type { Knex } from 'knex';

// Only a bounded comparison result can be cached alongside a reservation.
// Source content, repository names and credentials stay out of the ledger.
export async function up(db: Knex) {
  await db.schema.alterTable('insight_reservations', (t) => t.string('comparison', 256));
}
export async function down(db: Knex) {
  await db.raw('ALTER TABLE insight_reservations DROP COLUMN "comparison"');
}
