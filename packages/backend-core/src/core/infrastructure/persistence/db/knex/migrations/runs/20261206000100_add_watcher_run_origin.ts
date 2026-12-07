import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("runs", table => {
    table.uuid("watcherId").nullable();
    table.uuid("watcherCheckId").nullable();
    table.index(["watcherId", "watcherCheckId"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("runs", table => {
    table.dropIndex(["watcherId", "watcherCheckId"]);
    table.dropColumns("watcherId", "watcherCheckId");
  });
}
