import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable("webhook_deliveries", (table) => {
    table.uuid("id").primary();
    table.string("provider").notNullable();
    table.string("externalId").notNullable();
    table.string("event").notNullable();
    table.string("status").notNullable();
    table.timestamp("receivedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("processedAt");
    table.text("lastError");
    table.integer("attempts").notNullable().defaultTo(0);

    // Use jsonb for Postgres, json for SQLite
    if (isPostgres) {
      table.jsonb("payload");
      table.jsonb("metadata");
    } else {
      table.json("payload");
      table.json("metadata");
    }

    table.text("payloadRef");
    table.unique(["provider", "externalId"]);

    // Only add the check constraint for Postgres
    if (isPostgres) {
      table.check(
        `(payload IS NULL)::int + ("payloadRef" IS NULL)::int = 1`
      );
    }
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("webhook_deliveries");
}