import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("realtime_media_recordings", table => {
    table.string("idempotencyKey", 160).nullable();
    table.integer("requestedDurationSeconds").nullable();
    table.unique(["userId", "idempotencyKey"]);
  });

  await knex.schema.alterTable("realtime_media_analyses", table => {
    table.string("conversationId").nullable().references("id").inTable("conversations").onDelete("SET NULL").index();
    table.string("idempotencyKey", 160).nullable();
    table.unique(["userId", "idempotencyKey"]);
  });

  await knex.schema.createTable("realtime_media_snapshot_receipts", table => {
    table.uuid("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE").index();
    table.uuid("sessionId").notNullable().references("id").inTable("realtime_media_sessions").onDelete("CASCADE").index();
    table.string("idempotencyKey", 160).notNullable();
    table.string("state", 32).notNullable().index();
    table.uuid("mediaId").nullable().references("id").inTable("media").onDelete("SET NULL");
    table.string("mimeType", 80).nullable();
    table.bigInteger("fileSize").nullable();
    table.integer("width").nullable();
    table.integer("height").nullable();
    table.string("failureCode", 80).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.unique(["userId", "idempotencyKey"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("realtime_media_snapshot_receipts");
  await knex.schema.alterTable("realtime_media_analyses", table => {
    table.dropUnique(["userId", "idempotencyKey"]);
    table.dropColumn("idempotencyKey");
    table.dropColumn("conversationId");
  });
  await knex.schema.alterTable("realtime_media_recordings", table => {
    table.dropUnique(["userId", "idempotencyKey"]);
    table.dropColumn("requestedDurationSeconds");
    table.dropColumn("idempotencyKey");
  });
}
