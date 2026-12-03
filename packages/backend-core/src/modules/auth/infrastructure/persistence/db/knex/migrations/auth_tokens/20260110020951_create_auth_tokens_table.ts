import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';
  const authTokenTypes = [
    "password_reset",
    "email_confirmation",
    "identity_link",
    "identity_claim",
    "identity_unlink",
    "account_recovery",
    "account_access_recovery",
    "self_service_verification",
    "self_service_verification_challenge",
    "passkey_enrollment_challenge",
    "passkey_step_up_challenge",
    "passkey_step_up_verification",
    "passkey_login_challenge",
    "totp_enrollment_challenge",
    "totp_login_challenge",
    "totp_step_up_challenge",
    "totp_step_up_verification",
    "cli_operation_authorization",
  ];

  await knex.schema.createTable("auth_tokens", (table) => {
    table.string("id").primary();
    table.string("userId").nullable();
    table.binary("tokenHash").notNullable();
    table.enu("type", authTokenTypes).notNullable();
    table.timestamp("expiresAt", { useTz: true }).notNullable();
    table.timestamp("usedAt", { useTz: true }).nullable();
    table.timestamp("revokedAt", { useTz: true }).nullable();
    table.text("metadata").nullable();

    table.specificType("requestedIp", isPostgres ? "inet" : "varchar(255)").nullable();
    table.text("requestedUserAgent").nullable();
    table.specificType("consumedIp", isPostgres ? "inet" : "varchar(255)").nullable();
    table.text("consumedUserAgent").nullable();

    table.timestamp("createdAt", { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.index(["tokenHash"]);
    table.index(["userId"]);
    table.index(["type"]);
  });

  await knex.schema.alterTable("auth_tokens", (table) => {
    table.foreign("userId").references("id").inTable("users").onDelete("CASCADE");
  });

  if (isPostgres) {
    await knex.schema.raw(`
      CREATE INDEX auth_tokens_active_idx
      ON auth_tokens("userId")
      WHERE "usedAt" IS NULL AND "revokedAt" IS NULL;
    `);
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("auth_tokens");
}
