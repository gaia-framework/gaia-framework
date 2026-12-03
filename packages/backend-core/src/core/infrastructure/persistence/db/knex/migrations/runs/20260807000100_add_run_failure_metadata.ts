import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("runs", (table) => {
    table.string("errorCode").nullable();
    table.boolean("errorRetryable").nullable();
  });

  await knex.schema.alterTable("run_recovery_projections", (table) => {
    table.string("errorCode").nullable();
    table.boolean("errorRetryable").nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("run_recovery_projections", (table) => {
    table.dropColumn("errorRetryable");
    table.dropColumn("errorCode");
  });

  await knex.schema.alterTable("runs", (table) => {
    table.dropColumn("errorRetryable");
    table.dropColumn("errorCode");
  });
}
