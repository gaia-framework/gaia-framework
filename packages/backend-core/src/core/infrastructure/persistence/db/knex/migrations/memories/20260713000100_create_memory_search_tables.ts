import type { Knex } from "knex";

const DEFAULT_EMBEDDING_SPACE_KEY = "es_658b8349fdf53ab0fea65fc018c2748b589589655c82eca63c04b0240c527c08";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("memory_embeddings", table => {
    table.uuid("memoryId").notNullable();
    table.string("userId").notNullable();
    table.uuid("generationId").notNullable();
    table.string("embeddingSpaceKey", 67).notNullable();
    table.string("model").notNullable();
    table.string("contentHash", 64).notNullable();
    if (isPostgres) {
      table.specificType("embedding", "vector").nullable();
    } else {
      table.text("embedding").nullable();
    }
    table.integer("dimension").nullable();
    table.string("status", 16).notNullable().defaultTo("pending");
    table.check(
      '"status" IN (\'pending\', \'processing\', \'ready\', \'failed\')',
      [],
      "memory_embeddings_status_check",
    );
    table.check('("status" <> \'ready\') OR ("embedding" IS NOT NULL AND "dimension" > 0)', [], "memory_embeddings_ready_check");
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").notNullable().defaultTo(knex.fn.now());
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.timestamp("indexedAt").nullable();
    table.string("lastErrorCode", 64).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["memoryId", "generationId"], "memory_embeddings_primary");
    table
      .foreign(["memoryId", "userId"], "memory_embeddings_memory_owner_fk")
      .references(["id", "userId"])
      .inTable("memories")
      .onDelete("CASCADE");
    table.foreign(["generationId", "embeddingSpaceKey"], "memory_embeddings_generation_space_fk")
      .references(["id", "embeddingSpaceKey"])
      .inTable("embedding_projection_generations")
      .onDelete("CASCADE");
    table.index(
      ["generationId", "status", "nextAttemptAt", "leaseExpiresAt"],
      "memory_embeddings_work_idx",
    );
    table.index(
      ["userId", "generationId", "embeddingSpaceKey", "status", "dimension"],
      "memory_embeddings_search_idx",
    );
  });

  if (isPostgres) {
    await knex.raw('ALTER TABLE "memory_embeddings" ADD CONSTRAINT "memory_embeddings_vector_dims_check" CHECK ("embedding" IS NULL OR vector_dims("embedding") = "dimension")');
    await knex.raw(`
      CREATE INDEX "memories_content_search_idx"
      ON "memories"
      USING GIN (to_tsvector('simple', "content"))
    `);
    await createDefaultHnswIndexWhenSupported(knex);
    return;
  }

  if (!(await createSqliteFtsTableWhenSupported(knex))) {
    return;
  }
  await knex.raw(`
    CREATE TRIGGER "memory_fts_insert" AFTER INSERT ON "memories" BEGIN
      INSERT INTO "memory_fts"("memoryId", "userId", "content")
      VALUES (new."id", new."userId", new."content");
    END
  `);
  await knex.raw(`
    CREATE TRIGGER "memory_fts_update" AFTER UPDATE OF "content", "userId" ON "memories" BEGIN
      DELETE FROM "memory_fts" WHERE "memoryId" = old."id";
      INSERT INTO "memory_fts"("memoryId", "userId", "content")
      VALUES (new."id", new."userId", new."content");
    END
  `);
  await knex.raw(`
    CREATE TRIGGER "memory_fts_delete" AFTER DELETE ON "memories" BEGIN
      DELETE FROM "memory_fts" WHERE "memoryId" = old."id";
    END
  `);
  await knex.raw(`
    INSERT INTO "memory_fts"("memoryId", "userId", "content")
    SELECT "id", "userId", "content" FROM "memories"
  `);
}

async function createSqliteFtsTableWhenSupported(knex: Knex): Promise<boolean> {
  try {
    await knex.raw(`
      CREATE VIRTUAL TABLE "memory_fts"
      USING fts5("memoryId" UNINDEXED, "userId" UNINDEXED, "content")
    `);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message.toLocaleLowerCase() : "";
    if (message.includes("no such module") && message.includes("fts5")) {
      return false;
    }
    throw error;
  }
}

export async function down(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";
  if (isPostgres) {
    await knex.raw('DROP INDEX IF EXISTS "memory_embeddings_default_hnsw_idx"');
    await knex.raw('DROP INDEX IF EXISTS "memories_content_search_idx"');
  } else {
    await knex.raw('DROP TRIGGER IF EXISTS "memory_fts_insert"');
    await knex.raw('DROP TRIGGER IF EXISTS "memory_fts_update"');
    await knex.raw('DROP TRIGGER IF EXISTS "memory_fts_delete"');
    await knex.raw('DROP TABLE IF EXISTS "memory_fts"');
  }

  await knex.schema.dropTableIfExists("memory_embeddings");
}

async function createDefaultHnswIndexWhenSupported(knex: Knex): Promise<void> {
  const versionResult = await knex.raw<{ rows: Array<{ extversion: string }> }>(
    "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
  );
  const version = versionResult.rows[0]?.extversion;
  if (!version || !isVersionAtLeast(version, 0, 5)) {
    return;
  }

  await knex.raw(`
    CREATE INDEX "memory_embeddings_default_hnsw_idx"
    ON "memory_embeddings"
    USING hnsw (("embedding"::vector(1536)) vector_cosine_ops)
    WHERE "embeddingSpaceKey" = '${DEFAULT_EMBEDDING_SPACE_KEY}'
      AND "dimension" = 1536
      AND "status" = 'ready'
  `);
}

function isVersionAtLeast(version: string, minimumMajor: number, minimumMinor: number): boolean {
  const [major = 0, minor = 0] = version.split(".").map(value => Number.parseInt(value, 10));
  return major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
}
