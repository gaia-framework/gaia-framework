import type { Knex } from 'knex';

export async function up(db: Knex) {
  await db.schema.alterTable('delegation_policy', (table) => {
    table.integer('ownerDailyLimit').nullable();
    table.boolean('contextAllowed').notNullable().defaultTo(true);
  });
}

export async function down(db: Knex) {
  await db.schema.alterTable('delegation_policy', (table) =>
    table.dropColumns('ownerDailyLimit', 'contextAllowed'),
  );
}
