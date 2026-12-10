import { up as addCognition, down as dropCognition } from '../../db/knex/migrations/memories/20261208000100_add_cognitive_memory.js';
import { up as addScope, down as dropScope } from '../../db/knex/migrations/conversations/20261116000100_add_project_context_scope.js';
import { addProjectContextSchema } from '../../ProjectContextSchema.test.fixture.js';
import { expect } from "chai";
import createKnex, { Knex } from "knex";
import sinon from "sinon";
import { computeMemoryContentHash } from "../../../../domain/services/memory/MemoryPolicy.js";
import { up as createMemories } from "../../db/knex/migrations/memories/20250623010539_create_memories_table.js";
import { up as createMemorySearch } from "../../db/knex/migrations/memories/20260713000100_create_memory_search_tables.js";
import { KnexMemorySearchRepository } from "../../repositories/memory/KnexMemorySearchRepository.js";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";

const SPACE_KEY = `es_${"1".repeat(64)}`;
const GENERATION_ID = "00000000-0000-0000-0000-000000000101";

async function expectDatabaseRejection(operation: Promise<unknown>): Promise<void> {
  try {
    await operation;
    expect.fail("Expected database operation to fail");
  } catch (error) {
    expect(error).not.to.be.undefined;
  }
}

describe("Memory search migrations and SQLite adapter", () => {
  let knex: Knex;
  let sandbox: sinon.SinonSandbox;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    knex = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await knex.raw("PRAGMA foreign_keys = ON");
    await knex.schema.createTable("users", table => table.string("id").primary());
    await createEmbeddings(knex);
    await createMemories(knex);
    await createMemorySearch(knex);
    await addProjectContextSchema(knex);
    if (!await knex.schema.hasTable('messages')) await knex.schema.createTable('messages',t => {t.uuid('id').primary();t.text('content');t.string('role');t.string('conversationId');});
    await addCognition(knex);
    await knex("users").insert([{ id: "user-1" }, { id: "user-2" }]);
    await seedGeneration(GENERATION_ID);
  });

  afterEach(async () => {
    sandbox.restore();
    await knex.destroy();
  });

  it('preserves existing memories, projections and FTS triggers through the scope migration', async () => {
    await dropCognition(knex);
    await dropScope(knex);
    await insertMemory('existing', 'user-1', 'Original personal marker');
    const memory = await knex('memories').where({ id: 'existing' }).first();
    await knex('memory_embeddings').insert({ memoryId: memory.id, userId: memory.userId, generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY, model: 'model', contentHash: memory.contentHash, embedding: JSON.stringify([1, 0]),
      dimension: 2, status: 'ready', attemptCount: 0, nextAttemptAt: new Date() });
    await addScope(knex);

    expect(await knex('memory_embeddings').where({ memoryId: 'existing' })).to.have.length(1);
    expect(await knex('memory_fts').where({ memoryId: 'existing' })).to.have.length(1);
    expect(await knex('memories').where({ id: 'existing' }).first()).to.include({ content: memory.content, projectId: null, scopeKey: 'personal' });
    await knex('memories').where({ id: 'existing' }).update({ content: 'Updated marker', contentHash: computeMemoryContentHash('Updated marker') });
    expect((await knex('memory_fts').where({ memoryId: 'existing' }).first()).content).to.equal('Updated marker');
    await knex('memories').where({ id: 'existing' }).del();
    expect(await knex('memory_fts')).to.have.length(0);
  });

  async function insertMemory(id: string, userId: string, content: string): Promise<void> {
    await knex("memories").insert({
      id,
      userId,
      content,
      contentHash: computeMemoryContentHash(content),
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    });
  }

  it('rechecks canonical scope and content after a candidate is moved, changed or deleted', async () => {
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = new KnexMemorySearchRepository(knex, logger);
    const personal = { version: 1, projectId: null, mode: 'default' } as const;
    await knex('projects').insert({ id: 'private', userId: 'user-1', name: 'Private', memoryMode: 'project-only',
      createdAt: new Date(), updatedAt: new Date() });
    for (const id of ['moved', 'changed', 'deleted', 'retained']) {
      await insertMemory(id, 'user-1', `Marker ${id}`);
    }
    const candidates = (await repository.searchLexical('user-1', 'Marker', 10, personal)).map(item => item.memory);
    await knex('memories').where({ id: 'moved' }).update({ projectId: 'private', scopeKey: 'private' });
    await knex('memories').where({ id: 'changed' }).update({ content: 'Replacement', contentHash: computeMemoryContentHash('Replacement') });
    await knex('memories').where({ id: 'deleted' }).del();

    expect((await repository.revalidate('user-1', candidates, personal)).map(item => item.id)).to.deep.equal(['retained']);
    expect(await repository.revalidate('user-2', candidates, personal)).to.deep.equal([]);
    expect((await repository.revalidate('user-1', candidates, { version: 1, projectId: 'private', mode: 'project-only' }))
      .map(item => item.id)).to.deep.equal(['moved']);
  });

  async function seedGeneration(id: string): Promise<void> {
    await knex("embedding_spaces").insert({
      key: SPACE_KEY, profileId: "test", provider: "test", providerModel: "model", dimension: 2,
      modality: "text", metric: "cosine", normalization: "provider", documentProfile: "document",
      queryProfile: "query", profileVersion: 1, definitionHash: "1".repeat(64),
    }).onConflict("key").ignore();
    await knex("embedding_projection_generations").insert({
      id, feature: "memory", scopeKey: "user-1", profileId: "test", embeddingSpaceKey: SPACE_KEY,
      sourceSchemaVersion: 1, chunkerVersion: 1, projectionVersion: 1, status: "active",
      requiredCount: 0, readyCount: 0, failedCount: 0,
    });
  }

  it("keeps FTS user-scoped and synchronized across insert, update, and delete", async () => {
    await insertMemory("one", "user-1", "The user prefers PowerShell");
    await insertMemory("other", "user-2", "The user prefers PowerShell too");
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = new KnexMemorySearchRepository(knex, logger);

    expect((await repository.searchLexical("user-1", "PowerShell", 10)).map(result => result.memory.id))
      .to.deep.equal(["one"]);

    await knex("memories").where({ id: "one" }).update({
      content: "The user prefers pwsh",
      contentHash: computeMemoryContentHash("The user prefers pwsh"),
    });
    expect(await repository.searchLexical("user-1", "PowerShell", 10)).to.deep.equal([]);
    expect((await repository.searchLexical("user-1", "pwsh", 10)).map(result => result.memory.id))
      .to.deep.equal(["one"]);

    await knex("memories").where({ id: "one" }).del();
    expect(await repository.searchLexical("user-1", "pwsh", 10)).to.deep.equal([]);
  });

  it("enforces projection ownership, status, and cascading deletion", async () => {
    await insertMemory("one", "user-1", "PowerShell");
    const baseProjection = {
      memoryId: "one",
      userId: "user-1",
      generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY,
      model: "openai/text-embedding-3-small",
      contentHash: computeMemoryContentHash("PowerShell"),
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: new Date(),
    };
    await knex("memory_embeddings").insert(baseProjection);
    await seedGeneration("00000000-0000-0000-0000-000000000102");
    await expectDatabaseRejection(knex("memory_embeddings").insert({
      ...baseProjection,
      generationId: "00000000-0000-0000-0000-000000000102",
      userId: "user-2",
    }));
    await seedGeneration("00000000-0000-0000-0000-000000000103");
    await expectDatabaseRejection(knex("memory_embeddings").insert({
      ...baseProjection,
      generationId: "00000000-0000-0000-0000-000000000103",
      status: "unknown",
    }));

    await knex("users").where({ id: "user-1" }).del();
    expect(await knex("memory_embeddings").where({ memoryId: "one" })).to.deep.equal([]);
    expect(await knex("memory_fts").where({ memoryId: "one" })).to.deep.equal([]);
  });

  it("falls back to exact application cosine search when sqlite-vec is unavailable", async () => {
    await insertMemory("one", "user-1", "PowerShell");
    await insertMemory("two", "user-1", "Bash");
    for (const [memoryId, embedding] of [["one", [1, 0]], ["two", [0, 1]]] as const) {
      const memory = await knex("memories").where({ id: memoryId }).first();
      await knex("memory_embeddings").insert({
        memoryId,
        userId: "user-1",
        generationId: GENERATION_ID,
        embeddingSpaceKey: SPACE_KEY,
        model: "model",
        contentHash: memory.contentHash,
        embedding: JSON.stringify(embedding),
        dimension: 2,
        status: "ready",
        attemptCount: 1,
        nextAttemptAt: new Date(),
      });
    }
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const repository = new KnexMemorySearchRepository(knex, logger);

    const results = await repository.searchSemantic({
      userId: "user-1",
      model: "model",
      generationId: GENERATION_ID,
      embeddingSpaceKey: SPACE_KEY,
      embedding: [1, 0],
      dimension: 2,
      minSimilarity: 0.5,
      limit: 10,
    });

    expect(results.map(result => result.memory.id)).to.deep.equal(["one"]);
    sinon.assert.calledOnce(logger.warn);
  });
});
