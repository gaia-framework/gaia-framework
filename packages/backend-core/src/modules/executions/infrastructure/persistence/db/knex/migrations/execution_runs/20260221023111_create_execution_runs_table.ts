import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable("execution_runs", (table) => {
    table.uuid("id").primary();
    table.string("type").notNullable();
    table.string("status").notNullable();
    table.string("triggerKind");
    table.uuid("triggerId");
    table.string("queueProvider");
    table.string("queueName");
    table.string("queueJobId");
    table.integer("attempts").notNullable().defaultTo(0);
    table.text("lastError");

    // Use jsonb for Postgres, json for SQLite
    if (isPostgres) {
      table.jsonb("metadata");
    } else {
      table.json("metadata");
    }

    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("startedAt");
    table.timestamp("finishedAt");
    table.index(["status", "createdAt"], "execution_runs_status_created_at_idx");
    table.index(["type", "createdAt"], "execution_runs_type_created_at_idx");
    table.index(["triggerKind", "triggerId"], "execution_runs_trigger_idx");
    table.index(["queueJobId"], "execution_runs_queue_job_id_idx");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("execution_runs");
}