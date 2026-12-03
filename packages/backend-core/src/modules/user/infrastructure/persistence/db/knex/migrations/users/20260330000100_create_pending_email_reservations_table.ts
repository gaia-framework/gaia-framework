import type { Knex } from "knex";

// Retain the historical ledger entry; email_address_reservations owns this flow.
export async function up(_knex: Knex): Promise<void> {}

// Do not delete historical data when rolling back this compatibility entry.
export async function down(_knex: Knex): Promise<void> {}
