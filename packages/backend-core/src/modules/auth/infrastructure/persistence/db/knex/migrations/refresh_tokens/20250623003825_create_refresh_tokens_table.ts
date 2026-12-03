import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("auth_sessions", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("clientId", 64).notNullable();
    table.text("scope").notNullable();
    table.string("assuranceLevel", 32).notNullable();
    table.text("authenticationMethods").notNullable();
    table.string("authenticationProvider", 32).nullable();
    table.string("authenticationAccountType", 32).nullable();
    table.string("authenticationTenantId", 36).nullable();
    table.timestamp("authenticatedAt", { useTz: true }).notNullable();
    table.integer("authSessionVersion").notNullable().defaultTo(0);
    table.timestamp("idleExpiresAt", { useTz: true }).notNullable();
    table.timestamp("absoluteExpiresAt", { useTz: true }).notNullable();
    table.timestamp("lastRefreshedAt", { useTz: true }).notNullable();
    table.timestamp("lastUsedAt", { useTz: true }).notNullable();
    table.timestamp("revokedAt", { useTz: true }).nullable();
    table.string("revocationReason", 64).nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(["userId", "revokedAt"], "auth_sessions_user_active_idx");
    table.index(["idleExpiresAt"], "auth_sessions_idle_expiry_idx");
    table.index(["authenticationProvider", "authenticationTenantId"], "auth_sessions_provider_tenant_idx");
    table.check('"authSessionVersion" >= 0', [], "auth_sessions_version_nonnegative");
    if (isPostgres) {
      table.check(`
        (("authenticationProvider" IS NULL OR "authenticationProvider" <> 'msentra')
          AND "authenticationAccountType" IS NULL AND "authenticationTenantId" IS NULL)
        OR ("authenticationProvider" = 'msentra'
          AND "authenticationAccountType" IS NOT NULL
          AND "authenticationTenantId" IS NOT NULL
          AND (
            ("authenticationAccountType" = 'organization'
              AND "authenticationTenantId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
            OR ("authenticationAccountType" = 'personal'
              AND "authenticationTenantId" = '9188040d-6c67-4c5b-b112-36a304b66dad')
          ))
      `, [], "auth_sessions_microsoft_provenance_check");
    }
  });

  await knex.schema.createTable("auth_refresh_tokens", table => {
    table.uuid("id").primary();
    table.uuid("sessionId").notNullable().references("id").inTable("auth_sessions").onDelete("CASCADE");
    table.string("selector", 64).notNullable().unique();
    table.string("secretHash", 64).notNullable();
    table.integer("generation").notNullable();
    table.uuid("parentTokenId").nullable().references("id").inTable("auth_refresh_tokens").onDelete("SET NULL");
    table.uuid("replacementTokenId").nullable().references("id").inTable("auth_refresh_tokens").onDelete("SET NULL");
    table.timestamp("expiresAt", { useTz: true }).notNullable();
    table.timestamp("consumedAt", { useTz: true }).nullable();
    table.timestamp("revokedAt", { useTz: true }).nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.unique(["sessionId", "generation"], { indexName: "auth_refresh_tokens_session_generation_uq" });
    table.index(["sessionId", "revokedAt"], "auth_refresh_tokens_session_active_idx");
    table.index(["expiresAt"], "auth_refresh_tokens_expiry_idx");
    table.check('"generation" >= 0', [], "auth_refresh_tokens_generation_nonnegative");
  });

  await knex.schema.createTable("oauth_authorization_codes", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.uuid("sourceSessionId").notNullable().references("id").inTable("auth_sessions").onDelete("CASCADE");
    table.string("codeHash", 64).notNullable().unique();
    table.string("clientId", 64).notNullable();
    table.text("redirectUri").notNullable();
    table.string("codeChallenge", 128).notNullable();
    table.string("codeChallengeMethod", 8).notNullable();
    table.text("scope").notNullable();
    table.string("assuranceLevel", 32).notNullable();
    table.text("authenticationMethods").notNullable();
    table.string("authenticationProvider", 32).nullable();
    table.string("authenticationAccountType", 32).nullable();
    table.string("authenticationTenantId", 36).nullable();
    table.timestamp("authenticatedAt", { useTz: true }).notNullable();
    table.timestamp("expiresAt", { useTz: true }).notNullable();
    table.timestamp("consumedAt", { useTz: true }).nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(["expiresAt", "consumedAt"], "oauth_authorization_codes_active_idx");
    if (isPostgres) {
      table.check(`
        (("authenticationProvider" IS NULL OR "authenticationProvider" <> 'msentra')
          AND "authenticationAccountType" IS NULL AND "authenticationTenantId" IS NULL)
        OR ("authenticationProvider" = 'msentra'
          AND "authenticationAccountType" IS NOT NULL
          AND "authenticationTenantId" IS NOT NULL
          AND (
            ("authenticationAccountType" = 'organization'
              AND "authenticationTenantId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
            OR ("authenticationAccountType" = 'personal'
              AND "authenticationTenantId" = '9188040d-6c67-4c5b-b112-36a304b66dad')
          ))
      `, [], "oauth_authorization_codes_microsoft_provenance_check");
    }
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("oauth_authorization_codes");
  await knex.schema.dropTableIfExists("auth_refresh_tokens");
  await knex.schema.dropTableIfExists("auth_sessions");
}
