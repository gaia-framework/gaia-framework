import type { Knex } from "knex";

const previousTypes = [
  "password_reset",
  "email_confirmation",
  "identity_link",
  // Consolidated pre-release schemas can contain these before this ledger entry runs.
  "identity_unlink",
  "cli_operation_authorization",
  "identity_claim",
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
];

const nextTypes = [...previousTypes, "cli_oauth_authorization_code"];

function toSqlStringList(values: string[]): string {
  return values.map(value => `'${value.replace(/'/g, "''")}'`).join(", ");
}

export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client !== "pg") {
    return;
  }

  await knex.schema.raw('ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_type_check');
  await knex.schema.raw(`
    ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_type_check
    CHECK ("type" IN (${toSqlStringList(nextTypes)}))
  `);
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client !== "pg") {
    return;
  }

  await knex.schema.raw('ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_type_check');
  await knex.schema.raw(`
    ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_type_check
    CHECK ("type" IN (${toSqlStringList(previousTypes)}))
  `);
}
