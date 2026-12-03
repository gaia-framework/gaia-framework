import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("notifications", (table) => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.string("type").notNullable();
    table.string("title").notNullable();
    table.text("preview").notNullable();
    table.text("body").nullable();
    table.boolean("read").notNullable().defaultTo(false);
    table.boolean("archived").notNullable().defaultTo(false);
    table.string("priority").notNullable().defaultTo("normal");
    table.text("action").nullable();
    table.string("sourceType").nullable();
    table.string("sourceId").nullable();
    table.text("metadata").nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("readAt", { useTz: true }).nullable();
    table.timestamp("archivedAt", { useTz: true }).nullable();

    table.index(["userId", "createdAt"]);
    table.index(["userId", "read", "archived"]);
  });

  await knex.schema.alterTable("notifications", (table) => {
    table.foreign("userId").references("id").inTable("users").onDelete("CASCADE");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("notifications");
}