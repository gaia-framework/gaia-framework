import type { Knex } from "knex";

// UTC ISO instants sort identically in SQLite and PostgreSQL, including milliseconds.
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("watchers", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("conversationId").nullable();
    table.text("definition").notNullable();
    table.integer("revision").notNullable();
    table.string("status", 32).notNullable();
    table.uuid("lastGoodCheckId").nullable();
    table.boolean("lastMatched").notNullable().defaultTo(false);
    table.string("lastAlertAt", 24).nullable();
    table.string("nextCheckAt", 24).nullable();
    table.string("readyAt", 24).nullable();
    table.uuid("leaseToken").nullable();
    table.string("leaseUntil", 24).nullable();
    table.string("sourceDeviceId").nullable();
    table.string("sourceEventType").nullable();
    table.string("sourceStreamKey").nullable();
    table.string("closedThrough", 24).notNullable();
    table.string("createdAt", 24).notNullable();
    table.string("updatedAt", 24).notNullable();
    table.text("lastError").nullable();

    table.index(["status", "readyAt", "leaseUntil"]);
    table.index(["userId", "updatedAt"]);
    table.index(["userId", "sourceDeviceId", "sourceEventType", "status"]);
  });

  await knex.schema.createTable("watcher_checks", table => {
    table.uuid("id").primary();
    table.uuid("watcherId").notNullable().references("id").inTable("watchers").onDelete("CASCADE");
    table.integer("revision").notNullable();
    table.string("occurrenceKey").notNullable();
    table.string("scheduledAt", 24).notNullable();
    table.uuid("priorCheckId").nullable();
    table.text("candidate").nullable();
    table.binary("candidateGzip").nullable();
    table.string("observedAt", 24).nullable();
    table.string("gapStartedAt", 24).nullable();
    table.string("gapEndedAt", 24).nullable();
    table.string("expiresAt", 24).nullable();
    table.boolean("eventWindowUnavailable").notNullable().defaultTo(false);
    table.string("status", 32).notNullable();
    table.integer("attempts").notNullable().defaultTo(0);
    table.string("decision", 32).nullable();
    table.text("summary").nullable();
    table.string("completedAt", 24).nullable();
    table.string("deliveryStatus", 32).nullable();
    table.string("deliveryId").nullable();
    table.integer("deliveryAttempts").notNullable().defaultTo(0);
    table.uuid("deliveryToken").nullable();
    table.string("deliveryReadyAt", 24).nullable();

    table.unique(["watcherId", "revision", "occurrenceKey"]);
    table.index(["watcherId", "scheduledAt"]);
    table.index(["deliveryStatus", "deliveryReadyAt"]);
    table.index(["completedAt"]);
  });

  await knex.schema.createTable("watcher_event_inputs", table => {
    table.uuid("watcherId").notNullable().references("id").inTable("watchers").onDelete("CASCADE");
    table.integer("revision").notNullable();
    table.string("eventId").notNullable();
    table.string("occurredAt", 24).notNullable();
    table.string("receivedAt", 24).notNullable();
    table.text("evidence").notNullable();
    table.integer("evidenceBytes").notNullable();
    table.string("expiresAt", 24).nullable();
    table.uuid("checkId").nullable();
    table.primary(["watcherId", "revision", "eventId"]);
    table.index(["watcherId", "revision", "checkId", "occurredAt"]);
    table.index(["receivedAt"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("watcher_event_inputs");
  await knex.schema.dropTable("watcher_checks");
  await knex.schema.dropTable("watchers");
}
