import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('conversations', (table) => {
    table.string('workUpdates', 16).notNullable().defaultTo('inherit');
  });
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('conversations', (table) => table.dropColumn('workUpdates'));
}
