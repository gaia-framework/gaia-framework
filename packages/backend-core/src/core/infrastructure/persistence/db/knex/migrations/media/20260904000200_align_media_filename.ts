import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable("media") || await knex.schema.hasColumn("media", "fileName")) return;

  await knex.schema.alterTable("media", table => {
    table.string("fileName", 255).notNullable().defaultTo("media");
  });
}

// This migration repairs the canonical Media schema for databases that ran an
// older version of the original create migration. Rollback must retain data.
export function down(_knex: Knex): Promise<void> {
  return Promise.resolve();
}
