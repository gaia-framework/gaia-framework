import { Knex } from "knex";

const TABLE = "connected_device_routed_invocations";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(TABLE, table => {
    table.string("invocationId", 160).primary();
    table.string("targetId", 160).notNullable().index();
    table.string("action", 160).notNullable();
    table.string("idempotencyKey", 160).notNullable().unique();
    table.string("requestHash", 64).notNullable();
    table.string("resultHash", 64);
    table.bigInteger("ownerGeneration").notNullable();
    table.string("status", 40).notNullable().index();
    table.string("sanitizedErrorCode", 120);
    table.timestamp("deadlineAt").notNullable().index();
    table.timestamp("completedAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
