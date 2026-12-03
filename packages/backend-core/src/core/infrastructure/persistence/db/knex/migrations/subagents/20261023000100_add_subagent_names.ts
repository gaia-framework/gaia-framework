import type { Knex } from 'knex';

/** Preserve retained history while giving older workers a stable visible identity. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('subagents', table => {
    // A constant default permits native ADD COLUMN without rebuilding SQLite's
    // referenced table. A rebuild inside a migration transaction cascades deletes.
    table.string('name', 80).notNullable().defaultTo('Subagent');
  });
  await knex('subagents').update({ name: knex.raw("'Subagent ' || substr(??, 1, 8)", ['id']) });
}

export async function down(knex: Knex): Promise<void> {
  // This unreferenced column can be dropped natively on supported SQLite and
  // PostgreSQL versions; Knex's SQLite table reconstruction would cascade history.
  await knex.raw('ALTER TABLE ?? DROP COLUMN ??', ['subagents', 'name']);
}
