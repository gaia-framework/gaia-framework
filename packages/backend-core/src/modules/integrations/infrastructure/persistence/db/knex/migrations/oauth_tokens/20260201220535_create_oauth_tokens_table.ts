import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable("oauth_tokens", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.string("provider").notNullable();
    table.text("providerAccountId").notNullable();
    table.text("providerAccountUsername");
    table.text("accessToken").nullable();
    table.text("refreshToken");
    table.timestamp("expiresAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.string("authType").notNullable().defaultTo("oauth");
    table.text("scopes");
    table.boolean("isPrimary").notNullable().defaultTo(false);

    // Use jsonb for Postgres, json for SQLite
    if (isPostgres) {
      table.jsonb("metadata").nullable();
    } else {
      table.json("metadata").nullable();
    }

    table.unique(["userId", "provider", "providerAccountId", "authType"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("oauth_tokens");
}