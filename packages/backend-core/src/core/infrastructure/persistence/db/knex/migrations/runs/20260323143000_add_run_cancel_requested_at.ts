import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("runs", (table) => {
    table.timestamp("cancelRequestedAt").nullable().index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("runs", (table) => {
    table.dropColumn("cancelRequestedAt");
  });
}