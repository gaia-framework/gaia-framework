import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("user_events", table => {
    table.string("deliveryLeaseToken", 120).nullable();
    table.timestamp("deliveryLeaseExpiresAt", { useTz: true }).nullable();
    table.integer("deliveryAttempts").notNullable().defaultTo(0);
    table.timestamp("nextDeliveryAttemptAt", { useTz: true }).nullable();
    table.string("lastDeliveryError", 255).nullable();
    table.index(
      ["deliveredAt", "nextDeliveryAttemptAt", "deliveryLeaseExpiresAt"],
      "user_events_delivery_claim_idx",
    );
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("user_events", table => {
    table.dropIndex(
      ["deliveredAt", "nextDeliveryAttemptAt", "deliveryLeaseExpiresAt"],
      "user_events_delivery_claim_idx",
    );
    table.dropColumns(
      "deliveryLeaseToken",
      "deliveryLeaseExpiresAt",
      "deliveryAttempts",
      "nextDeliveryAttemptAt",
      "lastDeliveryError",
    );
  });
}
