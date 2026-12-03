import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasColumn('web_capture_reads', 'result')) {
    await knex.schema.alterTable('web_capture_reads', table => table.text('result').nullable());
  }
}

export async function down(_knex: Knex): Promise<void> {
  // Preserve immutable observations needed by saved answers across reader rollback.
}
