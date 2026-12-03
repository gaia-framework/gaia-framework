import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("connected_device_connections", table => {
    table.bigInteger("ownerGeneration").notNullable().defaultTo(0).index();
  });
  await knex.schema.alterTable("connected_device_event_watchers", table => {
    table.bigInteger("admissionVersion").notNullable().defaultTo(0);
    table.timestamp("lastAdmittedAt").index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("connected_device_event_watchers", table => {
    table.dropColumn("lastAdmittedAt");
    table.dropColumn("admissionVersion");
  });
  await knex.schema.alterTable("connected_device_connections", table => {
    table.dropColumn("ownerGeneration");
  });
}
