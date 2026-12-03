import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("run_execution_snapshots", (table) => {
    table.uuid("runId").primary().notNullable();
    if (isPostgres) {
      table.jsonb("payload").notNullable();
    } else {
      table.json("payload").notNullable();
    }
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());

    table
      .foreign("runId")
      .references("id")
      .inTable("runs")
      .onDelete("CASCADE");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("run_execution_snapshots");
}
