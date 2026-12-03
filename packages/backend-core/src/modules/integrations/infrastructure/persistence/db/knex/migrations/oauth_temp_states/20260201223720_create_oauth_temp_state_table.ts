import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("oauth_temp_states", (table) => {
    table.string("state").primary();
    table.string("userId").notNullable();
    table.string("challenge").nullable();
    table.string("codeVerifier").nullable();
    table.string("redirectUri").nullable();
    table.bigInteger("expiresAt").notNullable();
    table.string("ip").nullable();
    table.string("userAgent").nullable();
    table.string("txnId").nullable();
    if (knex.client.config.client === "pg") {
      table.jsonb("continuation").nullable();
    } else {
      table.json("continuation").nullable();
    }
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.string("type").nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("oauth_temp_states");
}
