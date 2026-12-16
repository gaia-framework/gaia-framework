import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('delegation_policy', (table) => {
    table.string('day', 10);
    table.integer('used').notNullable().defaultTo(0);
  });
}

export async function down(db: Knex) {
  await db.schema.alterTable('delegation_policy', (table) => {
    table.dropColumns('day', 'used');
  });
}
