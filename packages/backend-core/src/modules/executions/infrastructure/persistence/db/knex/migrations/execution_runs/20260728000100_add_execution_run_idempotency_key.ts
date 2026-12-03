import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("execution_runs", table => {
    table.string("idempotencyKey", 255).nullable();
    table.unique(
      ["idempotencyKey"],
      { indexName: "execution_runs_idempotency_key_unique" },
    );
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("execution_runs", table => {
    table.dropUnique(
      ["idempotencyKey"],
      "execution_runs_idempotency_key_unique",
    );
    table.dropColumn("idempotencyKey");
  });
}
