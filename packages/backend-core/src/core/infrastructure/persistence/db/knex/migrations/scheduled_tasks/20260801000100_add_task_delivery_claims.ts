import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("task_delivery_attempts", table => {
    table.string("leaseToken").nullable().index();
    table.timestamp("leaseExpiresAt").nullable().index();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").nullable().index();
    table.string("lastErrorCode", 120).nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("task_delivery_attempts", table => {
    table.dropColumn("lastErrorCode");
    table.dropColumn("nextAttemptAt");
    table.dropColumn("attemptCount");
    table.dropColumn("leaseExpiresAt");
    table.dropColumn("leaseToken");
  });
}
