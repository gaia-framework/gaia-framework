import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("connected_device_liveness_leases", table => {
    table.string("leaseKey", 64).primary();
    table.string("ownerId", 255).notNullable().index();
    table.timestamp("expiresAt").notNullable().index();
    table.timestamp("updatedAt").notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("connected_device_liveness_leases");
}
