import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("connected_device_event_watchers", table => {
    table.text("managementScope").nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("connected_device_event_watchers", table => {
    table.dropColumn("managementScope");
  });
}
