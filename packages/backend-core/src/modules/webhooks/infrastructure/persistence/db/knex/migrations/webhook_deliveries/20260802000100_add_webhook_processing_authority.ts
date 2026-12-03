import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("execution_runs", table => {
    table.uuid("processingToken").index();
    table.string("processingOwnerId");
    table.timestamp("processingLeaseExpiresAt").index();
  });
  await knex.schema.alterTable("webhook_deliveries", table => {
    table.uuid("processingToken").index();
    table.string("processingOwnerId");
    table.timestamp("processingLeaseExpiresAt").index();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("webhook_deliveries", table => {
    table.dropColumn("processingLeaseExpiresAt");
    table.dropColumn("processingOwnerId");
    table.dropColumn("processingToken");
  });
  await knex.schema.alterTable("execution_runs", table => {
    table.dropColumn("processingLeaseExpiresAt");
    table.dropColumn("processingOwnerId");
    table.dropColumn("processingToken");
  });
}
