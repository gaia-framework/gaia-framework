import type { Knex } from "knex";

function jsonColumn(table: Knex.CreateTableBuilder, name: string) {
  if (typeof (table as any).jsonb === "function") {
    (table as any).jsonb(name).notNullable();
    return;
  }

  table.json(name).notNullable();
}

async function ensureColumn(
  knex: Knex,
  tableName: string,
  columnName: string,
  addColumn: (table: Knex.AlterTableBuilder) => void,
): Promise<void> {
  const hasColumn = await knex.schema.hasColumn(tableName, columnName);
  if (hasColumn) {
    return;
  }

  await knex.schema.alterTable(tableName, (table) => {
    addColumn(table);
  });
}

async function ensureTaskDefinitionsTable(knex: Knex): Promise<void> {
  const hasTable = await knex.schema.hasTable("task_definitions");

  if (!hasTable) {
    await knex.schema.createTable("task_definitions", (table) => {
      table.uuid("id").primary();
      table.string("userId").notNullable().index();
      table.string("triggerType").notNullable();
      table.string("executionMode").notNullable();
      table.string("status").notNullable().index();
      table.uuid("originConversationId").nullable();
      table.uuid("targetConversationId").nullable();
      table.string("conversationRoutingPolicy").notNullable();
      jsonColumn(table, "deliveryChannels");
      jsonColumn(table, "schedule");
      jsonColumn(table, "payload");
      table.timestamp("nextTriggerAt").notNullable().index();
      table.timestamp("lastTriggeredAt").nullable();
      table.uuid("lastRunId").nullable();
      table.text("lastErrorMessage").nullable();
      table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
      table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());

      table.index(["status", "nextTriggerAt"], "task_definitions_status_nexttrigger_idx");
    });
    return;
  }

  await ensureColumn(knex, "task_definitions", "originConversationId", (table) => table.uuid("originConversationId").nullable());
  await ensureColumn(knex, "task_definitions", "targetConversationId", (table) => table.uuid("targetConversationId").nullable());
  await ensureColumn(knex, "task_definitions", "lastRunId", (table) => table.uuid("lastRunId").nullable());
  await ensureColumn(knex, "task_definitions", "lastErrorMessage", (table) => table.text("lastErrorMessage").nullable());
}

async function ensureTaskProcessingLeasesTable(knex: Knex): Promise<void> {
  const hasTable = await knex.schema.hasTable("task_processing_leases");
  if (hasTable) {
    return;
  }

  await knex.schema.createTable("task_processing_leases", (table) => {
    table.uuid("taskDefinitionId").primary().notNullable();
    table.string("ownerId").notNullable();
    table.timestamp("acquiredAt").notNullable();
    table.timestamp("lastRenewedAt").notNullable();
    table.timestamp("expiresAt").notNullable().index();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());

    table.foreign("taskDefinitionId").references("id").inTable("task_definitions").onDelete("CASCADE");
  });
}

async function ensureTaskExecutionsTable(knex: Knex): Promise<void> {
  const hasTable = await knex.schema.hasTable("task_executions");
  if (hasTable) {
    return;
  }

  await knex.schema.createTable("task_executions", (table) => {
    table.uuid("id").primary();
    table.uuid("taskDefinitionId").notNullable().index();
    table.string("userId").notNullable().index();
    table.string("executionMode").notNullable();
    table.string("status").notNullable().index();
    table.timestamp("scheduledFor").notNullable();
    table.timestamp("startedAt").notNullable();
    table.timestamp("completedAt").nullable();
    table.uuid("runId").nullable();
    table.uuid("messageId").nullable();
    table.text("errorMessage").nullable();
    table.text("skipReason").nullable();
    jsonColumn(table, "deliveryChannels");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());

    table.foreign("taskDefinitionId").references("id").inTable("task_definitions").onDelete("CASCADE");
    table.unique(["taskDefinitionId", "scheduledFor"], {
      indexName: "task_executions_task_occurrence_unique",
    });
  });
}

async function ensureTaskDeliveryAttemptsTable(knex: Knex): Promise<void> {
  const hasTable = await knex.schema.hasTable("task_delivery_attempts");
  if (hasTable) {
    return;
  }

  await knex.schema.createTable("task_delivery_attempts", (table) => {
    table.uuid("id").primary();
    table.uuid("taskExecutionId").notNullable().index();
    table.string("channel").notNullable();
    table.string("status").notNullable().index();
    table.timestamp("attemptedAt").notNullable();
    table.timestamp("completedAt").nullable();
    table.text("errorMessage").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());

    table.foreign("taskExecutionId").references("id").inTable("task_executions").onDelete("CASCADE");
    table.unique(["taskExecutionId", "channel"], {
      indexName: "task_delivery_attempts_execution_channel_unique",
    });
  });
}

export async function up(knex: Knex): Promise<void> {
  await ensureTaskDefinitionsTable(knex);
  await ensureTaskProcessingLeasesTable(knex);
  await ensureTaskExecutionsTable(knex);
  await ensureTaskDeliveryAttemptsTable(knex);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("task_delivery_attempts");
  await knex.schema.dropTableIfExists("task_executions");
  await knex.schema.dropTableIfExists("task_processing_leases");
  await knex.schema.dropTableIfExists("task_definitions");
}
