import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("connected_devices", table => {
    if (knex.client.config.client === "pg") table.jsonb("realtimeMediaSources");
    else table.json("realtimeMediaSources");
  });
  await knex.schema.alterTable("connected_device_connections", table => {
    if (knex.client.config.client === "pg") table.jsonb("realtimeMediaSources");
    else table.json("realtimeMediaSources");
  });
  await knex.schema.createTable("realtime_media_sessions", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE").index();
    table.uuid("deviceId").notNullable().references("id").inTable("connected_devices").onDelete("CASCADE").index();
    table.string("sourceId", 80).notNullable();
    table.string("profileId", 80).notNullable();
    table.string("transport", 40).notNullable();
    table.string("state", 32).notNullable().index();
    table.integer("revision").notNullable().defaultTo(1);
    table.integer("controlRevision").notNullable().defaultTo(1);
    table.string("provider", 32).notNullable();
    table.string("providerRoomId", 255).nullable().unique();
    table.string("providerIngressId", 255).nullable().unique();
    table.string("providerParticipantId", 255).nullable();
    table.string("activeSourceKey", 255).nullable().unique();
    table.string("idempotencyKey", 160).notNullable();
    table.timestamp("leaseExpiresAt").notNullable().index();
    table.timestamp("maximumEndsAt").notNullable().index();
    table.string("failureCode", 80).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.unique(["userId", "idempotencyKey"]);
    table.index(["userId", "createdAt"]);
  });

  await knex.schema.createTable("realtime_media_recordings", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE").index();
    table.uuid("sessionId").notNullable().references("id").inTable("realtime_media_sessions").onDelete("CASCADE").index();
    table.string("state", 32).notNullable().index();
    table.integer("revision").notNullable().defaultTo(1);
    table.string("providerEgressId", 255).nullable().unique();
    table.boolean("providerCleanupPending").notNullable().defaultTo(false).index();
    table.string("stagingObjectKey", 512).nullable().unique();
    table.uuid("mediaId").nullable().references("id").inTable("media").onDelete("SET NULL").unique();
    table.uuid("activeSessionKey").nullable().unique();
    table.boolean("interrupted").notNullable().defaultTo(false);
    table.timestamp("expiresAt").notNullable().index();
    table.string("failureCode", 80).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.index(["sessionId", "createdAt"]);
  });

  await knex.schema.createTable("realtime_media_provider_events", table => {
    table.uuid("id").primary();
    table.string("provider", 32).notNullable();
    table.string("providerEventId", 255).notNullable();
    table.string("eventType", 80).notNullable();
    table.timestamp("occurredAt").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.unique(["provider", "providerEventId"]);
  });

  await knex.schema.createTable("realtime_media_analyses", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE").index();
    table.uuid("sessionId").notNullable().references("id").inTable("realtime_media_sessions").onDelete("CASCADE").index();
    table.string("state", 32).notNullable().index();
    table.text("prompt").notNullable();
    table.integer("frameCount").notNullable();
    table.boolean("retainEvidence").notNullable().defaultTo(false);
    if (knex.client.config.client === "pg") table.jsonb("ephemeralMediaIds").nullable();
    else table.json("ephemeralMediaIds").nullable();
    table.uuid("runId").nullable().references("id").inTable("runs").onDelete("SET NULL").index();
    table.uuid("activeSessionKey").nullable().unique();
    table.string("failureCode", 80).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable("realtime_media_access_audits", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE").index();
    table.uuid("sessionId").notNullable().references("id").inTable("realtime_media_sessions").onDelete("CASCADE").index();
    table.string("action", 80).notNullable();
    table.timestamp("occurredAt").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.index(["sessionId", "occurredAt"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("realtime_media_access_audits");
  await knex.schema.dropTableIfExists("realtime_media_analyses");
  await knex.schema.dropTableIfExists("realtime_media_provider_events");
  await knex.schema.dropTableIfExists("realtime_media_recordings");
  await knex.schema.dropTableIfExists("realtime_media_sessions");
  await knex.schema.alterTable("connected_device_connections", table => table.dropColumn("realtimeMediaSources"));
  await knex.schema.alterTable("connected_devices", table => table.dropColumn("realtimeMediaSources"));
}
