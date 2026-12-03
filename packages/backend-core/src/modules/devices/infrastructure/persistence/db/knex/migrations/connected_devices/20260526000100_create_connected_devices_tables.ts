import type { Knex } from "knex";

const DEFAULT_COMMAND_HASH = "0".repeat(64);

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";
  const jsonColumn = (table: Knex.CreateTableBuilder, name: string) => {
    if (isPostgres) {
      table.jsonb(name);
    } else {
      table.json(name);
    }
  };

  await knex.schema.createTable("connected_devices", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.string("label");
    table.string("deviceName");
    table.string("deviceKind");
    table.string("platform");
    table.string("runtimeKind").notNullable();
    table.string("identityMode").notNullable().defaultTo("standalone").index();
    table.string("transport").notNullable().defaultTo("local_agent_websocket").index();
    table.string("physicalLink");
    table.uuid("parentDeviceId").references("id").inTable("connected_devices").onDelete("SET NULL").index();
    table.uuid("gatewayDeviceId").references("id").inTable("connected_devices").onDelete("SET NULL").index();
    table.string("clientKind");
    table.string("clientVersion");
    table.string("status").notNullable().index();
    table.boolean("trusted").notNullable().defaultTo(true);
    jsonColumn(table, "supportedActions");
    jsonColumn(table, "actionDescriptors");
    jsonColumn(table, "actionAvailability");
    jsonColumn(table, "supportedEvents");
    jsonColumn(table, "eventDescriptors");
    jsonColumn(table, "components");
    table.integer("capabilitySnapshotVersion").notNullable().defaultTo(0);
    table.string("capabilitySnapshotCorrelationId", 120);
    table.timestamp("capabilitySnapshotAcceptedAt");
    table.uuid("capabilitySnapshotConnectionId").index();
    table.timestamp("revokedAt");
    jsonColumn(table, "defaultAllowedRoots");
    table.text("defaultWorkingDirectory");
    jsonColumn(table, "defaultPermissions");
    table.timestamp("firstSeenAt").notNullable();
    table.timestamp("lastSeenAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("connected_device_connections", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").references("id").inTable("connected_devices").onDelete("SET NULL").index();
    table.string("sessionId").notNullable().unique();
    table.string("runtimeKind").notNullable();
    table.string("transport").notNullable().defaultTo("local_agent_websocket").index();
    table.string("status").notNullable().index();
    table.string("label");
    table.string("conversationId");
    table.timestamp("connectedAt");
    table.timestamp("disconnectedAt");
    table.timestamp("expiresAt");
    table.timestamp("lastHeartbeatAt");
    jsonColumn(table, "allowedRoots");
    table.text("workingDirectory");
    jsonColumn(table, "permissions");
    jsonColumn(table, "metadata");
    jsonColumn(table, "supportedActions");
    jsonColumn(table, "actionDescriptors");
    jsonColumn(table, "actionAvailability");
    jsonColumn(table, "supportedEvents");
    jsonColumn(table, "eventDescriptors");
    table.integer("capabilitySnapshotVersion").notNullable().defaultTo(0);
    table.string("capabilitySnapshotCorrelationId", 120);
    table.timestamp("capabilitySnapshotAcceptedAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("connected_device_credentials", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.string("method").notNullable();
    table.string("transport").notNullable().defaultTo("local_agent_websocket").index();
    table.text("keyHash").notNullable();
    table.string("keyPrefix").notNullable().unique();
    table.string("brokerCredentialId").unique();
    table.string("activationStatus", 24).notNullable().defaultTo("active").index();
    table.timestamp("activatedAt");
    table.timestamp("brokerRevokedAt");
    table.string("brokerProvider", 40).nullable().index();
    table.string("brokerAuthenticationMethod", 40).nullable();
    table.string("brokerCertificateThumbprint", 64).nullable().index();
    table.timestamp("brokerCertificateExpiresAt").nullable().index();
    table.string("brokerResourceId", 512).nullable();
    jsonColumn(table, "scopes");
    table.uuid("createdByEnrollmentId").index();
    table.timestamp("lastUsedAt");
    table.timestamp("expiresAt");
    table.timestamp("rotatedAt");
    table.timestamp("revokedAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("connected_device_enrollments", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.string("status").notNullable().index();
    table.string("requestedLabel");
    table.string("requestedDeviceName");
    table.string("requestedDeviceKind");
    table.string("runtimeKind").notNullable();
    table.string("requestedTransport").notNullable().defaultTo("local_agent_websocket").index();
    table.text("userCodeHash").notNullable();
    table.string("userCodeLookupHash").notNullable().unique();
    table.integer("redeemAttemptCount").notNullable().defaultTo(0);
    table.timestamp("lastRedeemAttemptAt");
    table.timestamp("lockedAt");
    table.timestamp("expiresAt").notNullable().index();
    table.timestamp("consumedAt");
    table.timestamp("revokedAt");
    table.uuid("deviceId").references("id").inTable("connected_devices").onDelete("SET NULL").index();
    table.uuid("credentialId").references("id").inTable("connected_device_credentials").onDelete("SET NULL").index();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("connected_device_action_audits", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").references("id").inTable("connected_devices").onDelete("SET NULL").index();
    table.uuid("connectionId").references("id").inTable("connected_device_connections").onDelete("SET NULL").index();
    table.string("sessionId").index();
    table.string("runtimeKind").notNullable();
    table.string("action").notNullable();
    table.string("permissionCategory").notNullable();
    table.string("status").notNullable().index();
    table.timestamp("requestedAt").notNullable().index();
    table.timestamp("completedAt");
    table.text("targetSummary");
    table.text("error");
  });

  await knex.schema.createTable("connected_device_events", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.uuid("connectionId").references("id").inTable("connected_device_connections").onDelete("SET NULL").index();
    table.string("sessionId").notNullable().index();
    table.string("eventType").notNullable().index();
    table.string("sourceEventId", 128);
    table.string("sourceEventHash", 64);
    table.string("streamKey", 160);
    table.string("deliveryMode", 32);
    table.timestamp("expiresAt").index();
    table.string("ingressTransport", 40).notNullable();
    jsonColumn(table, "payload");
    table.string("severity").notNullable().defaultTo("info").index();
    table.timestamp("occurredAt").notNullable();
    table.timestamp("receivedAt").notNullable().index();
    table.index(["userId", "deviceId", "occurredAt", "id"], "connected_device_events_device_occurred_idx");
    table.index(["userId", "occurredAt", "id"], "connected_device_events_user_occurred_idx");
    table.unique(["deviceId", "sourceEventId"], { indexName: "connected_device_events_source_event_unique" });
  });

  await knex.schema.createTable("connected_device_commands", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.uuid("actionAuditId").references("id").inTable("connected_device_action_audits").onDelete("SET NULL").index();
    table.string("action").notNullable().index();
    jsonColumn(table, "payload");
    table.string("requiredPermission").notNullable();
    table.string("transport").notNullable().defaultTo("embedded_http").index();
    table.string("commandHash", 64).notNullable().defaultTo(DEFAULT_COMMAND_HASH);
    table.string("outcomeCertainty").notNullable().defaultTo("known").index();
    table.string("status").notNullable().index();
    table.string("idempotencyKey").index();
    table.timestamp("leaseExpiresAt").index();
    table.timestamp("expiresAt").notNullable().index();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.integer("cancellationAttemptCount").notNullable().defaultTo(0);
    table.timestamp("dispatchedAt");
    table.timestamp("receivedAt");
    table.timestamp("cancellationRequestedAt").index();
    table.timestamp("cancellationLeaseExpiresAt").index();
    table.timestamp("cancellationDispatchedAt");
    table.timestamp("cancellationAcknowledgedAt").index();
    table.string("cancellationAcknowledgmentStatus", 32);
    table.timestamp("deliveredAt");
    table.timestamp("completedAt").index();
    jsonColumn(table, "resultPayload");
    table.text("lastError");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.index(["userId", "deviceId", "status", "expiresAt"], "connected_device_embedded_commands_delivery_idx");
    table.index(["transport", "status", "expiresAt"], "connected_device_commands_dispatch_idx");
    table.index(
      ["transport", "cancellationRequestedAt", "cancellationAcknowledgedAt"],
      "connected_device_commands_cancel_idx",
    );
  });

  await knex.schema.createTable("connected_device_artifact_transfers", table => {
    table.string("id", 128).primary();
    table.string("userId").notNullable().index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.uuid("connectionId").references("id").inTable("connected_device_connections").onDelete("SET NULL").index();
    table.string("transport").notNullable().index();
    table.string("purpose", 128).notNullable();
    table.string("contentType", 160).notNullable();
    table.bigInteger("size").notNullable();
    table.string("sha256", 64).notNullable();
    table.string("status", 32).notNullable().index();
    table.string("parentType", 32).notNullable();
    table.string("parentId", 128).notNullable().index();
    table.integer("nextSequence").notNullable().defaultTo(0);
    table.bigInteger("receivedBytes").notNullable().defaultTo(0);
    table.string("stagingPrefix", 512).notNullable();
    table.string("stagedMediaId").index();
    table.string("mediaId").index();
    table.timestamp("mediaPublishedAt").index();
    table.text("lastError");
    table.timestamp("expiresAt").notNullable().index();
    table.timestamp("completedAt");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.index(["deviceId", "status", "expiresAt"], "connected_device_artifact_transfers_active_idx");
  });

  await knex.schema.createTable("connected_device_artifact_chunks", table => {
    table.string("transferId", 128).notNullable().references("id").inTable("connected_device_artifact_transfers").onDelete("CASCADE");
    table.integer("sequence").notNullable();
    table.bigInteger("offset").notNullable();
    table.integer("byteCount").notNullable();
    table.string("sha256", 64).notNullable();
    table.string("storageBucket", 255).notNullable();
    table.string("storageKey", 1024).notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["transferId", "sequence"]);
  });

  await knex.schema.createTable("connected_device_event_watchers", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.string("name").notNullable();
    table.boolean("enabled").notNullable().defaultTo(true).index();
    table.uuid("deviceId").references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.string("eventType").notNullable().index();
    jsonColumn(table, "condition");
    table.integer("cooldownSeconds").notNullable().defaultTo(300);
    table.integer("failureBackoffSeconds").notNullable().defaultTo(60);
    table.integer("hourlyAttemptLimit").notNullable().defaultTo(12);
    jsonColumn(table, "effects");
    table.string("originConversationId").index();
    table.string("targetConversationId").index();
    table.timestamp("lastAttemptedAt").index();
    table.timestamp("lastTriggeredAt").index();
    table.timestamp("lastErrorAt").index();
    table.uuid("lastMatchedEventId").references("id").inTable("connected_device_events").onDelete("SET NULL").index();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.integer("triggerCount").notNullable().defaultTo(0);
    table.text("lastError");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.index(["userId", "eventType", "enabled"]);
    table.index(["userId", "deviceId", "eventType"]);
  });

  await knex.schema.createTable("connected_device_event_watcher_executions", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("watcherId").notNullable().references("id").inTable("connected_device_event_watchers").onDelete("CASCADE").index();
    table.uuid("eventId").notNullable().references("id").inTable("connected_device_events").onDelete("CASCADE").index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.string("status").notNullable().index();
    table.text("error");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now()).index();
    table.index(["userId", "watcherId", "createdAt"]);
  });

  await knex.schema.createTable("connected_device_event_watcher_effect_executions", (table) => {
    table.uuid("id").primary();
    table.string("userId").notNullable().index();
    table.uuid("executionId").notNullable().references("id").inTable("connected_device_event_watcher_executions").onDelete("CASCADE").index();
    table.uuid("watcherId").notNullable().references("id").inTable("connected_device_event_watchers").onDelete("CASCADE").index();
    table.uuid("eventId").notNullable().references("id").inTable("connected_device_events").onDelete("CASCADE").index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.string("effectId").notNullable().index();
    table.string("effectType").notNullable().index();
    table.string("status").notNullable().index();
    table.string("notificationId").index();
    table.string("conversationId").index();
    table.string("runId").index();
    table.string("actionAuditId").index();
    table.text("error");
    table.timestamp("startedAt").notNullable().defaultTo(knex.fn.now()).index();
    table.timestamp("completedAt");
    table.index(["userId", "executionId"]);
    table.index(["userId", "watcherId", "startedAt"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("connected_device_event_watcher_effect_executions");
  await knex.schema.dropTableIfExists("connected_device_event_watcher_executions");
  await knex.schema.dropTableIfExists("connected_device_event_watchers");
  await knex.schema.dropTableIfExists("connected_device_artifact_chunks");
  await knex.schema.dropTableIfExists("connected_device_artifact_transfers");
  await knex.schema.dropTableIfExists("connected_device_commands");
  await knex.schema.dropTableIfExists("connected_device_events");
  await knex.schema.dropTableIfExists("connected_device_action_audits");
  await knex.schema.dropTableIfExists("connected_device_enrollments");
  await knex.schema.dropTableIfExists("connected_device_credentials");
  await knex.schema.dropTableIfExists("connected_device_connections");
  await knex.schema.dropTableIfExists("connected_devices");
}
