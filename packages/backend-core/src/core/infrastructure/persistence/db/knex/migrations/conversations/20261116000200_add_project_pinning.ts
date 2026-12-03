import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('projects', table => {
    table.boolean('pinned').notNullable().defaultTo(false);
  });
}

export async function down(db: Knex): Promise<void> {
  await db.raw('ALTER TABLE ?? DROP COLUMN ??', ['projects', 'pinned']);
}
