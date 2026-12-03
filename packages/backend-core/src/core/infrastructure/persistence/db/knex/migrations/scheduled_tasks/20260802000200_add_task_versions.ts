import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("task_definitions", (table) => {
    table.integer("version").notNullable().defaultTo(0);
  });
  await knex.schema.alterTable("task_executions", (table) => {
    table.integer("version").notNullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("task_executions", (table) => {
    table.dropColumn("version");
  });
  await knex.schema.alterTable("task_definitions", (table) => {
    table.dropColumn("version");
  });
}
