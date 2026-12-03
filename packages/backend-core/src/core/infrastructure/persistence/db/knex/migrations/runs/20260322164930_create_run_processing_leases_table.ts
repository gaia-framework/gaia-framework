import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("run_processing_leases", (table) => {
    table.uuid("runId").primary().notNullable();
    table.string("ownerId").notNullable();
    table.timestamp("acquiredAt").notNullable();
    table.timestamp("lastRenewedAt").notNullable();
    table.timestamp("expiresAt").notNullable().index();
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
  await knex.schema.dropTableIfExists("run_processing_leases");
}
