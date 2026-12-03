import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE INDEX oauth_temp_states_mcp_expiry_idx ON oauth_temp_states ("expiresAt", state)
    WHERE substr(state, 1, 4) = 'mcp-'
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw("DROP INDEX oauth_temp_states_mcp_expiry_idx");
}
