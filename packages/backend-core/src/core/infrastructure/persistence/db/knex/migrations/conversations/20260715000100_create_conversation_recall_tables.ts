import type { Knex } from "knex";

const DEFAULT_EMBEDDING_SPACE_KEY = "es_658b8349fdf53ab0fea65fc018c2748b589589655c82eca63c04b0240c527c08";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("conversation_recall_preferences", table => {
    table.string("userId").primary();
    table.boolean("enabled").notNullable().defaultTo(true);
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("userId").references("users.id").onDelete("CASCADE");
  });

  await knex.schema.createTable("conversation_recall_index_state", table => {
    table.string("conversationId").primary();
    table.bigInteger("desiredRevision").notNullable().defaultTo(0);
    table.bigInteger("activeLexicalRevision").nullable();
    table.bigInteger("activeSemanticRevision").nullable();
    table.uuid("activeSemanticGenerationId").nullable();
    table.string("activeSemanticEmbeddingSpaceKey", 67).nullable();
    table.integer("dirtyFromSequence").nullable();
    table.boolean("fullRebuildRequired").notNullable().defaultTo(true);
    table.integer("chunkerVersion").notNullable().defaultTo(2);
    table.integer("projectionSchemaVersion").notNullable().defaultTo(2);
    table.integer("extractionPolicyVersion").notNullable().defaultTo(1);
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").notNullable().defaultTo(knex.fn.now());
    table.string("lastErrorCode", 64).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("conversationId").references("conversations.id").onDelete("CASCADE");
    table.foreign("activeSemanticGenerationId").references("embedding_projection_generations.id").onDelete("SET NULL");
    table.foreign("activeSemanticEmbeddingSpaceKey").references("embedding_spaces.key").onDelete("SET NULL");
    table.index(["nextAttemptAt", "leaseExpiresAt"], "conversation_recall_state_work_idx");
  });

  await knex.schema.createTable("conversation_recall_chunks", table => {
    table.uuid("id").primary();
    table.string("conversationId").notNullable();
    table.integer("chunkerVersion").notNullable();
    table.integer("projectionSchemaVersion").notNullable();
    table.integer("extractionPolicyVersion").notNullable();
    table.integer("startSequence").notNullable();
    table.integer("endSequence").notNullable();
    table.timestamp("startedAt").notNullable();
    table.timestamp("endedAt").notNullable();
    table.text("title").notNullable();
    table.text("body").notNullable();
    table.text("embeddingText").notNullable();
    table.integer("tokenCount").notNullable();
    table.string("contentHash", 64).notNullable();
    table.integer("sourceCount").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("conversationId").references("conversations.id").onDelete("CASCADE");
    table.index(["conversationId", "startSequence", "endSequence"], "conversation_recall_chunks_range_idx");
    table.unique(
      ["conversationId", "chunkerVersion", "projectionSchemaVersion", "extractionPolicyVersion", "startSequence", "endSequence", "contentHash"],
      { indexName: "conversation_recall_chunks_identity_unique" },
    );
  });

  await knex.schema.createTable("conversation_recall_chunk_sources", table => {
    table.uuid("chunkId").notNullable();
    table.uuid("messageId").notNullable();
    table.integer("ordinal").notNullable();
    table.integer("sequence").notNullable();
    table.string("role", 16).notNullable();
    table.timestamp("messageTimestamp").notNullable();
    table.string("contentHash", 64).notNullable();
    table.integer("startOffset").notNullable();
    table.integer("endOffset").notNullable();
    table.check('"startOffset" >= 0', [], "conversation_recall_chunk_sources_start_check");
    table.check('"endOffset" > "startOffset"', [], "conversation_recall_chunk_sources_end_check");
    table.primary(["chunkId", "ordinal"], "conversation_recall_chunk_sources_primary");
    table.unique(["chunkId", "messageId", "startOffset", "endOffset"], { indexName: "conversation_recall_chunk_sources_span_unique" });
    table.foreign("chunkId").references("conversation_recall_chunks.id").onDelete("CASCADE");
    table.foreign("messageId").references("messages.id").onDelete("CASCADE");
    table.index(["messageId"], "conversation_recall_chunk_sources_message_idx");
  });

  await knex.schema.createTable("conversation_recall_revision_chunks", table => {
    table.string("conversationId").notNullable();
    table.bigInteger("revision").notNullable();
    table.integer("ordinal").notNullable();
    table.uuid("chunkId").notNullable();
    table.primary(["conversationId", "revision", "ordinal"], "conversation_recall_revision_chunks_primary");
    table.unique(["conversationId", "revision", "chunkId"], { indexName: "conversation_recall_revision_chunks_chunk_unique" });
    table.foreign("conversationId").references("conversations.id").onDelete("CASCADE");
    table.foreign("chunkId").references("conversation_recall_chunks.id").onDelete("CASCADE");
    table.index(["chunkId"], "conversation_recall_revision_chunks_lookup_idx");
  });

  await knex.schema.createTable("conversation_recall_embeddings", table => {
    table.uuid("chunkId").notNullable();
    table.string("conversationId").notNullable();
    table.uuid("generationId").notNullable();
    table.string("embeddingSpaceKey", 67).notNullable();
    table.string("model").notNullable();
    table.string("contentHash", 64).notNullable();
    if (isPostgres) table.specificType("embedding", "vector").nullable();
    else table.text("embedding").nullable();
    table.integer("dimension").nullable();
    table.string("status", 16).notNullable().defaultTo("pending");
    table.check('"status" IN (\'pending\', \'processing\', \'ready\', \'failed\')', [], "conversation_recall_embeddings_status_check");
    table.check('("status" <> \'ready\') OR ("embedding" IS NOT NULL AND "dimension" > 0)', [], "conversation_recall_embeddings_ready_check");
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").notNullable().defaultTo(knex.fn.now());
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.timestamp("indexedAt").nullable();
    table.string("lastErrorCode", 64).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["chunkId", "generationId"], "conversation_recall_embeddings_primary");
    table.foreign("chunkId").references("conversation_recall_chunks.id").onDelete("CASCADE");
    table.foreign("conversationId").references("conversations.id").onDelete("CASCADE");
    table.foreign(["generationId", "embeddingSpaceKey"], "conversation_recall_embeddings_generation_space_fk")
      .references(["id", "embeddingSpaceKey"])
      .inTable("embedding_projection_generations")
      .onDelete("CASCADE");
    table.index(["generationId", "status", "nextAttemptAt", "leaseExpiresAt"], "conversation_recall_embeddings_work_idx");
    table.index(["conversationId", "generationId", "embeddingSpaceKey", "status", "dimension"], "conversation_recall_embeddings_search_idx");
  });

  if (isPostgres) {
    await knex.raw('ALTER TABLE "conversation_recall_embeddings" ADD CONSTRAINT "conversation_recall_embeddings_vector_dims_check" CHECK ("embedding" IS NULL OR vector_dims("embedding") = "dimension")');
    await knex.raw(`CREATE INDEX "conversation_recall_chunks_search_idx" ON "conversation_recall_chunks" USING GIN ((setweight(to_tsvector('simple', "title"), 'A') || setweight(to_tsvector('simple', "body"), 'B')))`);
    await createDefaultHnswIndexWhenSupported(knex);
  } else {
    await createSqliteSearchArtifacts(knex);
  }
}

export async function down(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";
  if (isPostgres) {
    await knex.raw('DROP INDEX IF EXISTS "conversation_recall_embeddings_default_hnsw_idx"');
    await knex.raw('DROP INDEX IF EXISTS "conversation_recall_chunks_search_idx"');
  } else {
    await knex.raw('DROP TRIGGER IF EXISTS "conversation_recall_fts_insert"');
    await knex.raw('DROP TRIGGER IF EXISTS "conversation_recall_fts_delete"');
    await knex.raw('DROP TABLE IF EXISTS "conversation_recall_fts"');
  }
  await knex.schema.dropTableIfExists("conversation_recall_embeddings");
  await knex.schema.dropTableIfExists("conversation_recall_revision_chunks");
  await knex.schema.dropTableIfExists("conversation_recall_chunk_sources");
  await knex.schema.dropTableIfExists("conversation_recall_chunks");
  await knex.schema.dropTableIfExists("conversation_recall_index_state");
  await knex.schema.dropTableIfExists("conversation_recall_preferences");
}

async function createSqliteSearchArtifacts(knex: Knex): Promise<void> {
  try {
    await knex.raw('CREATE VIRTUAL TABLE "conversation_recall_fts" USING fts5("chunkId" UNINDEXED, "conversationId" UNINDEXED, "title", "body")');
  } catch (error) {
    const message = error instanceof Error ? error.message.toLocaleLowerCase() : "";
    if (message.includes("no such module") && message.includes("fts5")) return;
    throw error;
  }
  await knex.raw(`CREATE TRIGGER "conversation_recall_fts_insert" AFTER INSERT ON "conversation_recall_chunks" BEGIN INSERT INTO "conversation_recall_fts"("chunkId", "conversationId", "title", "body") VALUES (new."id", new."conversationId", new."title", new."body"); END`);
  await knex.raw(`CREATE TRIGGER "conversation_recall_fts_delete" AFTER DELETE ON "conversation_recall_chunks" BEGIN DELETE FROM "conversation_recall_fts" WHERE "chunkId" = old."id"; END`);
}

async function createDefaultHnswIndexWhenSupported(knex: Knex): Promise<void> {
  const result = await knex.raw<{ rows: Array<{ extversion: string }> }>("SELECT extversion FROM pg_extension WHERE extname = 'vector'");
  const version = result.rows[0]?.extversion;
  if (!version || !isVersionAtLeast(version, 0, 5)) return;
  await knex.raw(`CREATE INDEX "conversation_recall_embeddings_default_hnsw_idx" ON "conversation_recall_embeddings" USING hnsw (("embedding"::vector(1536)) vector_cosine_ops) WHERE "embeddingSpaceKey" = '${DEFAULT_EMBEDDING_SPACE_KEY}' AND "dimension" = 1536 AND "status" = 'ready'`);
}

function isVersionAtLeast(version: string, minimumMajor: number, minimumMinor: number): boolean {
  const [major = 0, minor = 0] = version.split(".").map(value => Number.parseInt(value, 10));
  return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
}
