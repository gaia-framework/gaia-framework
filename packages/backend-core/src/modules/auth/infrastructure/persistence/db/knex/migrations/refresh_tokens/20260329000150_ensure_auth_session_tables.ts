import type { Knex } from "knex";
import { up as createAuthSessionTables } from "./20250623003825_create_refresh_tokens_table.js";

const sessionTables = ["auth_sessions", "auth_refresh_tokens", "oauth_authorization_codes"] as const;

export async function up(knex: Knex): Promise<void> {
  const existing = await Promise.all(sessionTables.map(table => knex.schema.hasTable(table)));
  if (existing.every(Boolean)) return;
  if (existing.some(Boolean)) {
    throw new Error("Cannot create auth session tables over a partial existing schema");
  }
  await createAuthSessionTables(knex);
}

// Forward-only repair: these tables may predate this migration's no-op up.
export async function down(_knex: Knex): Promise<void> {}
