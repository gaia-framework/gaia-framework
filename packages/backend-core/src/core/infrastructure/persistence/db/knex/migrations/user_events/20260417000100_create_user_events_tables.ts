import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("user_event_streams", (table) => {
    table.string("userId").primary();
    table.bigInteger("lastSequence").notNullable().defaultTo(0);
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("user_events", (table) => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.bigInteger("sequence").notNullable();
    table.string("family").notNullable();
    table.string("type").notNullable();
    table.string("aggregateType").notNullable();
    table.string("aggregateId").notNullable();
    table.integer("payloadVersion").notNullable().defaultTo(1);
    table.text("payload").notNullable();
    table.timestamp("occurredAt", { useTz: true }).notNullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("deliveredAt", { useTz: true }).nullable();

    table.unique(["userId", "sequence"]);
    table.index(["userId", "sequence"]);
    table.index(["deliveredAt", "createdAt"]);
  });

  await knex.schema.alterTable("user_event_streams", (table) => {
    table.foreign("userId").references("id").inTable("users").onDelete("CASCADE");
  });

  await knex.schema.alterTable("user_events", (table) => {
    table.foreign("userId").references("id").inTable("users").onDelete("CASCADE");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("user_events");
  await knex.schema.dropTableIfExists("user_event_streams");
}