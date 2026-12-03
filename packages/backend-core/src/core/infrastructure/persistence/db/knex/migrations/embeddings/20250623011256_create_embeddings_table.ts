import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";
  if (isPostgres) {
    await knex.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await knex.raw('CREATE EXTENSION IF NOT EXISTS "vector"');
  }

  await knex.schema.createTable("embedding_spaces", table => {
    table.string("key", 67).primary();
    table.string("profileId", 128).notNullable();
    table.string("provider", 64).notNullable();
    table.string("providerModel", 192).notNullable();
    table.integer("dimension").notNullable();
    table.string("modality", 24).notNullable();
    table.string("metric", 24).notNullable();
    table.string("normalization", 24).notNullable();
    table.string("documentProfile", 128).notNullable();
    table.string("queryProfile", 128).notNullable();
    table.integer("profileVersion").notNullable();
    table.string("definitionHash", 64).notNullable().unique();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.check('"dimension" > 0', [], "embedding_spaces_dimension_check");
    table.check('"profileVersion" > 0', [], "embedding_spaces_profile_version_check");
    table.check('"modality" IN (\'text\', \'image\', \'multimodal\')', [], "embedding_spaces_modality_check");
    table.check('"metric" IN (\'cosine\', \'dot_product\', \'euclidean\')', [], "embedding_spaces_metric_check");
  });

  await knex.schema.createTable("embedding_projection_generations", table => {
    table.uuid("id").primary();
    table.string("feature", 64).notNullable();
    table.string("scopeKey", 192).notNullable();
    table.string("profileId", 128).notNullable();
    table.string("embeddingSpaceKey", 67).notNullable();
    table.integer("sourceSchemaVersion").notNullable();
    table.integer("chunkerVersion").notNullable();
    table.integer("projectionVersion").notNullable();
    table.string("status", 16).notNullable().defaultTo("building");
    table.bigInteger("requiredCount").notNullable().defaultTo(0);
    table.bigInteger("readyCount").notNullable().defaultTo(0);
    table.bigInteger("failedCount").notNullable().defaultTo(0);
    table.timestamp("startedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("validatedAt").nullable();
    table.timestamp("activatedAt").nullable();
    table.timestamp("retiredAt").nullable();
    table.string("failureCode", 64).nullable();
    table.foreign("embeddingSpaceKey").references("embedding_spaces.key").onDelete("RESTRICT");
    table.check('"feature" IN (\'knowledge\', \'memory\', \'conversation-recall\')', [], "embedding_projection_generations_feature_check");
    table.check('"status" IN (\'building\', \'active\', \'retired\', \'failed\')', [], "embedding_projection_generations_status_check");
    table.check('"requiredCount" >= 0 AND "readyCount" >= 0 AND "failedCount" >= 0', [], "embedding_projection_generations_count_check");
    table.check('"readyCount" + "failedCount" <= "requiredCount"', [], "embedding_projection_generations_coverage_check");
    table.unique(["id", "embeddingSpaceKey"], { indexName: "embedding_projection_generations_space_unique" });
    table.unique(["feature", "scopeKey", "id"], { indexName: "embedding_projection_generations_target_unique" });
    table.index(["feature", "scopeKey", "status"], "embedding_projection_generations_target_idx");
  });

  await knex.schema.createTable("embedding_projection_targets", table => {
    table.string("feature", 64).notNullable();
    table.string("scopeKey", 192).notNullable();
    table.string("desiredProfileId", 128).notNullable();
    table.uuid("activeGenerationId").nullable();
    table.uuid("buildingGenerationId").nullable();
    table.uuid("previousGenerationId").nullable();
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["feature", "scopeKey"], "embedding_projection_targets_primary");
    table.foreign(["feature", "scopeKey", "activeGenerationId"], "embedding_projection_targets_active_fk")
      .references(["feature", "scopeKey", "id"]).inTable("embedding_projection_generations").onDelete("RESTRICT");
    table.foreign(["feature", "scopeKey", "buildingGenerationId"], "embedding_projection_targets_building_fk")
      .references(["feature", "scopeKey", "id"]).inTable("embedding_projection_generations").onDelete("RESTRICT");
    table.foreign(["feature", "scopeKey", "previousGenerationId"], "embedding_projection_targets_previous_fk")
      .references(["feature", "scopeKey", "id"]).inTable("embedding_projection_generations").onDelete("RESTRICT");
  });

  await knex.schema.createTable("embeddings", table => {
    table.uuid("id").primary();
    table.text("text").notNullable();
    table.integer("chunkIndex").notNullable().defaultTo(0);
    table.uuid("chunkGroupId").notNullable();
    table.string("contentHash", 64).notNullable();
    table.string("userId").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("userId").references("users.id").onDelete("CASCADE");
    table.unique(["id", "userId"], { indexName: "embeddings_id_user_unique" });
    table.unique(["userId", "chunkGroupId", "chunkIndex"], { indexName: "embeddings_chunk_unique" });
    table.index(["userId", "createdAt"], "embeddings_user_created_idx");
  });

  await knex.schema.createTable("embedding_projections", table => {
    table.uuid("embeddingId").notNullable();
    table.uuid("generationId").notNullable();
    table.string("userId").notNullable();
    table.string("embeddingSpaceKey", 67).notNullable();
    table.string("contentHash", 64).notNullable();
    if (isPostgres) table.specificType("embedding", "vector").nullable();
    else table.text("embedding").nullable();
    table.integer("dimension").nullable();
    table.string("status", 16).notNullable().defaultTo("pending");
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").notNullable().defaultTo(knex.fn.now());
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.timestamp("indexedAt").nullable();
    table.string("lastErrorCode", 64).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["embeddingId", "generationId"], "embedding_projections_primary");
    table.foreign(["embeddingId", "userId"], "embedding_projections_owner_fk")
      .references(["id", "userId"]).inTable("embeddings").onDelete("CASCADE");
    table.foreign(["generationId", "embeddingSpaceKey"], "embedding_projections_generation_space_fk")
      .references(["id", "embeddingSpaceKey"]).inTable("embedding_projection_generations").onDelete("CASCADE");
    table.check('"status" IN (\'pending\', \'processing\', \'ready\', \'failed\')', [], "embedding_projections_status_check");
    table.check('("status" <> \'ready\') OR ("embedding" IS NOT NULL AND "dimension" > 0)', [], "embedding_projections_ready_check");
    table.index(["generationId", "status", "nextAttemptAt", "leaseExpiresAt"], "embedding_projections_work_idx");
    table.index(["userId", "generationId", "embeddingSpaceKey", "status", "dimension"], "embedding_projections_search_idx");
  });

  await knex.schema.createTable("embedding_projection_events", table => {
    table.uuid("id").primary();
    table.string("feature", 64).notNullable();
    table.string("scopeKey", 192).notNullable();
    table.uuid("generationId").notNullable();
    table.string("eventType", 24).notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.foreign(["feature", "scopeKey", "generationId"], "embedding_projection_events_generation_fk")
      .references(["feature", "scopeKey", "id"]).inTable("embedding_projection_generations").onDelete("CASCADE");
    table.check('"eventType" IN (\'activated\', \'rolled_back\')', [], "embedding_projection_events_type_check");
    table.index(["feature", "scopeKey", "createdAt"], "embedding_projection_events_target_idx");
  });

  if (isPostgres) {
    await knex.raw('ALTER TABLE "embedding_projections" ADD CONSTRAINT "embedding_projections_vector_dims_check" CHECK ("embedding" IS NULL OR vector_dims("embedding") = "dimension")');
    await createDefaultHnswIndexWhenSupported(knex);
  }
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client === "pg") await knex.raw('DROP INDEX IF EXISTS "embedding_projections_default_hnsw_idx"');
  await knex.schema.dropTableIfExists("embedding_projection_events");
  await knex.schema.dropTableIfExists("embedding_projections");
  await knex.schema.dropTableIfExists("embeddings");
  await knex.schema.dropTableIfExists("embedding_projection_targets");
  await knex.schema.dropTableIfExists("embedding_projection_generations");
  await knex.schema.dropTableIfExists("embedding_spaces");
  if (knex.client.config.client === "pg") {
    await knex.raw('DROP EXTENSION IF EXISTS "vector"');
    await knex.raw('DROP EXTENSION IF EXISTS "uuid-ossp"');
  }
}

async function createDefaultHnswIndexWhenSupported(knex: Knex): Promise<void> {
  const result = await knex.raw<{ rows: Array<{ extversion: string }> }>("SELECT extversion FROM pg_extension WHERE extname = 'vector'");
  const version = result.rows[0]?.extversion;
  if (!version || !isVersionAtLeast(version, 0, 5)) return;
  await knex.raw(`CREATE INDEX "embedding_projections_default_hnsw_idx" ON "embedding_projections" USING hnsw (("embedding"::vector(1536)) vector_cosine_ops) WHERE "embeddingSpaceKey" = 'es_658b8349fdf53ab0fea65fc018c2748b589589655c82eca63c04b0240c527c08' AND "dimension" = 1536 AND "status" = 'ready'`);
}

function isVersionAtLeast(version: string, minimumMajor: number, minimumMinor: number): boolean {
  const [major = 0, minor = 0] = version.split(".").map(value => Number.parseInt(value, 10));
  return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
}
