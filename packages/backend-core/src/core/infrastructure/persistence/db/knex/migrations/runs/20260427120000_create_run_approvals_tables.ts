import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("run_approval_checkpoints", (table) => {
    if (isPostgres) {
      table.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
      table.uuid("runId").notNullable();
    } else {
      table.uuid("id").primary();
      table.uuid("runId").notNullable();
    }

    table.string("approvalRequestId").notNullable();
    table.string("provider").notNullable();
    table.string("status").notNullable();
    table.uuid("baseSnapshotRunId").notNullable();
    table.integer("baseMessageCount").notNullable();

    if (isPostgres) {
      table.jsonb("continuationDelta").notNullable();
      table.jsonb("toolCalls").notNullable();
    } else {
      table.json("continuationDelta").notNullable();
      table.json("toolCalls").notNullable();
    }

    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("consumedAt");

    table.foreign("runId").references("id").inTable("runs").onDelete("CASCADE");
    table.index(["runId", "status"], "run_approval_checkpoints_run_status_idx");
  });

  await knex.schema.createTable("run_approval_requests", (table) => {
    if (isPostgres) {
      table.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
      table.uuid("runId").notNullable();
      table.uuid("checkpointId").notNullable();
    } else {
      table.uuid("id").primary();
      table.uuid("runId").notNullable();
      table.uuid("checkpointId").notNullable();
    }

    table.string("userId").notNullable();
    table.string("approvalBatchHash").notNullable();
    table.string("status").notNullable();
    table.text("summary").notNullable();

    if (isPostgres) {
      table.jsonb("gatedToolCalls").notNullable();
      table.jsonb("metadata");
    } else {
      table.json("gatedToolCalls").notNullable();
      table.json("metadata");
    }

    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("decidedAt");
    table.string("decidedByUserId");

    table.foreign("runId").references("id").inTable("runs").onDelete("CASCADE");
    table.foreign("checkpointId").references("id").inTable("run_approval_checkpoints").onDelete("CASCADE");
    table.index(["runId", "status"], "run_approval_requests_run_status_idx");
    table.unique(["runId", "approvalBatchHash"], "run_approval_requests_batch_uniq");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("run_approval_requests");
  await knex.schema.dropTableIfExists("run_approval_checkpoints");
}
