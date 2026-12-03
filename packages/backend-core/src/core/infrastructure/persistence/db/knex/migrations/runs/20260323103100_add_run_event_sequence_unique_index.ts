import type { Knex } from "knex";

const INDEX_NAME = "run_events_run_id_sequence_unique";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("run_events", (table) => {
    table.unique(["runId", "sequence"], INDEX_NAME);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("run_events", (table) => {
    table.dropUnique(["runId", "sequence"], INDEX_NAME);
  });
}
