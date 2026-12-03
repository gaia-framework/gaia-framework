import type { Knex } from "knex";

interface DuplicateGroup {
  readonly watcherId: string;
  readonly eventId: string;
  readonly effectId?: string;
}

interface ExecutionRow {
  readonly id: string;
  readonly status: string;
  readonly createdAt: Date | string;
}

interface EffectExecutionRow {
  readonly id: string;
  readonly status: string;
  readonly startedAt: Date | string;
}

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(
    "connected_device_event_evaluations",
    table => {
      table.uuid("eventId").primary()
        .references("id")
        .inTable("connected_device_events")
        .onDelete("CASCADE");
      table.string("status").notNullable().defaultTo("pending").index();
      table.integer("attempts").notNullable().defaultTo(0);
      table.timestamp("nextAttemptAt").nullable().index();
      table.string("leaseToken", 160).nullable().index();
      table.timestamp("leaseExpiresAt").nullable().index();
      table.string("lastError", 255).nullable();
      table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
      table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
      table.timestamp("completedAt").nullable();
      table.index(
        ["status", "nextAttemptAt", "leaseExpiresAt"],
        "connected_device_event_evaluations_claim_idx",
      );
    },
  );

  await reconcileDuplicateWatcherExecutions(knex);
  await reconcileDuplicateEffectExecutions(knex);

  await knex.schema.alterTable(
    "connected_device_event_watcher_executions",
    table => {
      table.unique(
        ["watcherId", "eventId"],
        { indexName: "connected_device_watcher_event_unique" },
      );
    },
  );
  await knex.schema.alterTable(
    "connected_device_event_watcher_effect_executions",
    table => {
      table.unique(
        ["watcherId", "eventId", "effectId"],
        { indexName: "connected_device_watcher_event_effect_unique" },
      );
    },
  );
}

async function reconcileDuplicateWatcherExecutions(knex: Knex): Promise<void> {
  const groups = await knex("connected_device_event_watcher_executions")
    .select("watcherId", "eventId")
    .count({ count: "*" })
    .groupBy("watcherId", "eventId")
    .havingRaw("COUNT(*) > 1") as Array<DuplicateGroup & { count: number }>;

  for (const group of groups) {
    const rows = await knex("connected_device_event_watcher_executions")
      .select("id", "status", "createdAt")
      .where({ watcherId: group.watcherId, eventId: group.eventId })
      .orderBy("createdAt", "asc") as ExecutionRow[];
    const keeper = selectPreferredExecution(rows);
    const duplicateIds = rows
      .filter(row => row.id !== keeper.id)
      .map(row => row.id);
    await knex("connected_device_event_watcher_effect_executions")
      .whereIn("executionId", duplicateIds)
      .update({ executionId: keeper.id });
    await knex("connected_device_event_watcher_executions")
      .whereIn("id", duplicateIds)
      .delete();
  }
}

async function reconcileDuplicateEffectExecutions(knex: Knex): Promise<void> {
  const groups = await knex(
    "connected_device_event_watcher_effect_executions",
  )
    .select("watcherId", "eventId", "effectId")
    .count({ count: "*" })
    .groupBy("watcherId", "eventId", "effectId")
    .havingRaw("COUNT(*) > 1") as Array<DuplicateGroup & { count: number }>;

  for (const group of groups) {
    const rows = await knex(
      "connected_device_event_watcher_effect_executions",
    )
      .select("id", "status", "startedAt")
      .where({
        watcherId: group.watcherId,
        eventId: group.eventId,
        effectId: group.effectId,
      })
      .orderBy("startedAt", "asc") as EffectExecutionRow[];
    const keeper = selectPreferredEffectExecution(rows);
    await knex("connected_device_event_watcher_effect_executions")
      .whereIn(
        "id",
        rows.filter(row => row.id !== keeper.id).map(row => row.id),
      )
      .delete();
  }
}

function selectPreferredExecution(rows: ExecutionRow[]): ExecutionRow {
  return [...rows].sort((left, right) =>
    executionStatusPriority(right.status)
      - executionStatusPriority(left.status)
    || new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime(),
  )[0]!;
}

function selectPreferredEffectExecution(
  rows: EffectExecutionRow[],
): EffectExecutionRow {
  return [...rows].sort((left, right) =>
    effectStatusPriority(right.status) - effectStatusPriority(left.status)
    || new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime(),
  )[0]!;
}

function executionStatusPriority(status: string): number {
  return {
    pending: 0,
    error: 1,
    partial: 2,
    success: 3,
  }[status] ?? 0;
}

function effectStatusPriority(status: string): number {
  return {
    pending: 0,
    skipped: 1,
    error: 2,
    outcome_unknown: 3,
    success: 4,
  }[status] ?? 0;
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(
    "connected_device_event_watcher_effect_executions",
    table => {
      table.dropUnique(
        ["watcherId", "eventId", "effectId"],
        "connected_device_watcher_event_effect_unique",
      );
    },
  );
  await knex.schema.alterTable(
    "connected_device_event_watcher_executions",
    table => {
      table.dropUnique(
        ["watcherId", "eventId"],
        "connected_device_watcher_event_unique",
      );
    },
  );
  await knex.schema.dropTableIfExists(
    "connected_device_event_evaluations",
  );
}
