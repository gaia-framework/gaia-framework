import { up as addCognition } from '../../db/knex/migrations/memories/20261208000100_add_cognitive_memory.js';
import { addProjectContextSchema } from '../../ProjectContextSchema.test.fixture.js';
import { expect } from "chai";
import createKnex, { Knex } from "knex";
import { computeMemoryContentHash } from "../../../../domain/services/memory/MemoryPolicy.js";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";
import { up as createMemories } from "../../db/knex/migrations/memories/20250623010539_create_memories_table.js";
import { up as createMemorySearch } from "../../db/knex/migrations/memories/20260713000100_create_memory_search_tables.js";
import { KnexMemoryEmbeddingProjectionRepository } from "./KnexMemoryEmbeddingProjectionRepository.js";

describe("KnexMemoryEmbeddingProjectionRepository", () => {
  let knex: Knex;
  let repository: KnexMemoryEmbeddingProjectionRepository;
  const model = "openai/text-embedding-3-small";
  const generationId = "10000000-0000-4000-8000-000000000001";
  const space = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);

  beforeEach(async () => {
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
    await knex.schema.createTable('messages',t=>{t.uuid('id').primary();t.text('content');t.string('role');t.string('conversationId');});
    await addCognition(knex);
    await knex("users").insert({ id: "user" });
    await knex("embedding_spaces").insert({
      key: space.key,
      profileId: space.id,
      provider: space.provider,
      providerModel: space.providerModel,
      dimension: space.dimension,
      modality: space.modality,
      metric: space.metric,
      normalization: space.normalization,
      documentProfile: space.documentProfile,
      queryProfile: space.queryProfile,
      profileVersion: space.profileVersion,
      definitionHash: space.definitionHash,
    });
    await knex("embedding_projection_generations").insert({
      id: generationId,
      feature: "memory",
      scopeKey: "user",
      profileId: space.id,
      embeddingSpaceKey: space.key,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
      status: "building",
    });
    repository = new KnexMemoryEmbeddingProjectionRepository(knex);
  });

  afterEach(async () => knex.destroy());

  async function insertMemory(content = "PowerShell"): Promise<string> {
    const contentHash = computeMemoryContentHash(content);
    await knex("memories").insert({ id: "memory", userId: "user", content, contentHash });
    return contentHash;
  }

  it("invalidates an in-flight vector, indexes only the eligible remainder, and drops fully suppressed vectors", async () => {
    const original = await insertMemory("Production runs on Azure. I prefer tea.");
    const remainder = "I prefer tea.";
    const reconcile = () => repository.ensurePendingProjections(model,50,generationId,space.key,"user");
    const claim = () => repository.claimPendingProjections({model,generationId,limit:1,leaseDurationMs:60_000,now:new Date(Date.now()+1000)});
    await reconcile();
    const [first] = await claim();
    expect(first.contentHash).to.equal(original);
    await knex("memory_supersessions").insert({memoryId:"memory",remaining:remainder,remainingHash:computeMemoryContentHash(remainder),supersededAt:Date.now()});
    expect(await repository.completeProjection({...first,embedding:[1,0],dimension:2,indexedAt:new Date()})).to.equal(false);
    await reconcile();
    const [second] = await claim();
    expect(second.content).to.equal(remainder);
    expect(await repository.completeProjection({...second,embedding:[0,1],dimension:2,indexedAt:new Date()})).to.equal(true);
    await knex("memory_supersessions").where({memoryId:"memory"}).update({remaining:null,remainingHash:null});
    await reconcile();
    expect(await claim()).to.be.empty;
    expect(await repository.getProjectionStats(generationId)).to.include({required:0,ready:0});
    expect(await knex("memory_embeddings")).to.be.empty;
  });

  it("reconciles, leases, and completes a projection with lease-token protection", async () => {
    const contentHash = await insertMemory();
    expect(await repository.ensurePendingProjections(model, 50, generationId, space.key, "user")).to.equal(1);
    const now = new Date("2026-01-01T00:00:00Z");
    await knex("memory_embeddings").update({ nextAttemptAt: now });

    const [lease] = await repository.claimPendingProjections({ model, generationId, limit: 1, leaseDurationMs: 60_000, now });
    expect(lease).to.include({ memoryId: "memory", userId: "user", contentHash, attemptCount: 1 });
    expect(await repository.completeProjection({
      memoryId: "memory",
      generationId,
      embeddingSpaceKey: space.key,
      model,
      contentHash,
      leaseToken: "stale-token",
      embedding: [1, 0],
      dimension: 2,
      indexedAt: now,
    })).to.equal(false);
    expect(await repository.completeProjection({
      memoryId: "memory",
      generationId,
      embeddingSpaceKey: space.key,
      model,
      contentHash,
      leaseToken: lease.leaseToken,
      embedding: [1, 0],
      dimension: 2,
      indexedAt: now,
    })).to.equal(true);

    expect(await knex("memory_embeddings").where({ memoryId: "memory" }).first())
      .to.include({ status: "ready", dimension: 2, leaseToken: null });
    expect(await repository.getProjectionStats(generationId)).to.deep.include({
      pending: 0,
      processing: 0,
      ready: 1,
      failed: 0,
    });
  });

  it("recovers expired leases and rejects completions for stale content hashes", async () => {
    const originalHash = await insertMemory();
    await repository.ensureProjection({ memoryId: "memory", userId: "user", contentHash: originalHash, generationId, embeddingSpaceKey: space.key, model });
    const firstNow = new Date("2026-01-01T00:00:00Z");
    await knex("memory_embeddings").update({ nextAttemptAt: firstNow });
    const [firstLease] = await repository.claimPendingProjections({
      model,
      generationId,
      limit: 1,
      leaseDurationMs: 1_000,
      now: firstNow,
    });

    const secondNow = new Date("2026-01-01T00:00:02Z");
    const [recoveredLease] = await repository.claimPendingProjections({
      model,
      generationId,
      limit: 1,
      leaseDurationMs: 1_000,
      now: secondNow,
    });
    expect(recoveredLease.attemptCount).to.equal(2);
    expect(recoveredLease.recoveredLease).to.equal(true);
    expect(recoveredLease.leaseToken).not.to.equal(firstLease.leaseToken);

    const newContent = "PowerShell 7";
    const newHash = computeMemoryContentHash(newContent);
    await knex("memories").where({ id: "memory" }).update({ content: newContent, contentHash: newHash });
    expect(await repository.completeProjection({
      memoryId: "memory",
      generationId,
      embeddingSpaceKey: space.key,
      model,
      contentHash: originalHash,
      leaseToken: recoveredLease.leaseToken,
      embedding: [1, 0],
      dimension: 2,
      indexedAt: secondNow,
    })).to.equal(false);

    expect(await repository.ensurePendingProjections(model, 50, generationId, space.key, "user")).to.equal(1);
    expect(await knex("memory_embeddings").where({ memoryId: "memory" }).first())
      .to.include({ contentHash: newHash, status: "pending", attemptCount: 0 });
  });

  it("records bounded failure state only for the matching active lease", async () => {
    const contentHash = await insertMemory();
    await repository.ensureProjection({ memoryId: "memory", userId: "user", contentHash, generationId, embeddingSpaceKey: space.key, model });
    const now = new Date("2026-01-01T00:00:00Z");
    await knex("memory_embeddings").update({ nextAttemptAt: now });
    const [lease] = await repository.claimPendingProjections({ model, generationId, limit: 1, leaseDurationMs: 1_000, now });
    const nextAttemptAt = new Date("2026-01-01T01:00:00Z");

    expect(await repository.failProjection({
      memoryId: "memory",
      generationId,
      model,
      contentHash,
      leaseToken: lease.leaseToken,
      errorCode: "embedding_provider_error",
      nextAttemptAt,
      failed: true,
    })).to.equal(true);
    expect(await knex("memory_embeddings").where({ memoryId: "memory" }).first())
      .to.include({ status: "failed", lastErrorCode: "embedding_provider_error", leaseToken: null });
  });

  it("resets a ready projection immediately when canonical content changes", async () => {
    const originalHash = await insertMemory();
    await repository.ensureProjection({ memoryId: "memory", userId: "user", contentHash: originalHash, generationId, embeddingSpaceKey: space.key, model });
    await knex("memory_embeddings").where({ memoryId: "memory", model }).update({
      status: "ready",
      embedding: JSON.stringify([1, 0]),
      dimension: 2,
      attemptCount: 3,
      indexedAt: new Date("2026-01-01T00:00:00.000Z"),
      lastErrorCode: "old_error",
    });

    const newHash = computeMemoryContentHash("PowerShell 7");
    await knex("memories").where({ id: "memory" }).update({
      content: "PowerShell 7",
      contentHash: newHash,
    });
    await repository.ensureProjection({ memoryId: "memory", userId: "user", contentHash: newHash, generationId, embeddingSpaceKey: space.key, model });

    expect(await knex("memory_embeddings").where({ memoryId: "memory", model }).first()).to.include({
      contentHash: newHash,
      status: "pending",
      embedding: null,
      dimension: null,
      attemptCount: 0,
      indexedAt: null,
      lastErrorCode: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
  });
});
