import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';
  await knex.schema.createTable("workspace_runs", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable();
    table.string("conversationId");
    table.uuid("parentRunId").nullable().index("workspace_runs_parentRunId_idx");
    table.string("status").notNullable();
    table.string("runnerImage").notNullable();
    table.string("runnerProvider").notNullable();
    table.string("runnerId");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("startedAt");
    table.timestamp("finishedAt");
    table.text("lastError");
    if (isPostgres) {
      table.jsonb("outputs");
      table.jsonb("metadata");
    } else {
      table.json("outputs");
      table.json("metadata");
    }
    table.timestamp("expiresAt");
    table.integer("maxDurationMs");
    table.integer("idleTimeoutMs");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("workspace_runs");
}
