import type { Knex } from "knex";

const previousTypes = [
  "password_reset",
  "email_confirmation",
  "identity_link",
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
  "cli_oauth_authorization_code",
];

// Preserve historical rows; application validation controls which token types can be issued.
const currentTypes = [...previousTypes, "identity_unlink", "cli_operation_authorization"];

function toSqlStringList(values: string[]): string {
  return values.map(value => `'${value.replaceAll("'", "''")}'`).join(", ");
}

async function replaceTypeConstraint(knex: Knex, values: string[]): Promise<void> {
  if (knex.client.config.client !== "pg") {
    return;
  }

  await knex.schema.raw('ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_type_check');
  await knex.schema.raw(`
    ALTER TABLE auth_tokens
    ADD CONSTRAINT auth_tokens_type_check
    CHECK ("type" IN (${toSqlStringList(values)}))
  `);
}

export async function up(knex: Knex): Promise<void> {
  await replaceTypeConstraint(knex, currentTypes);
}

// Forward-only widening: rollback must not reject tokens issued after this repair.
export async function down(_knex: Knex): Promise<void> {}
