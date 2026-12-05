import { expect } from "chai";
import { randomUUID } from "node:crypto";
import sinon from "sinon";
import createKnex, { type Knex } from "knex";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";
import { KnexEmbeddingProjectionGenerationRepository } from "./KnexEmbeddingProjectionGenerationRepository.js";

describe("KnexEmbeddingProjectionGenerationRepository", () => {
  let knex: Knex;
  let repository: KnexEmbeddingProjectionGenerationRepository;
  let schema: string | undefined;
  const sandbox = sinon.createSandbox();

  beforeEach(async () => {
    const postgresUrl = process.env.GAIA_EMBEDDING_TEST_POSTGRES_URL;
    if (postgresUrl) {
      schema = `embedding_generation_${randomUUID().replaceAll("-", "")}`;
      knex = createKnex({ client: "pg", connection: postgresUrl, searchPath: [schema, "public"], pool: { min: 0, max: 2 } });
      await knex.raw("CREATE SCHEMA ??", [schema]);
    } else {
      knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
      await knex.raw("PRAGMA foreign_keys = ON");
    }
    await knex.schema.createTable("users", table => table.string("id").primary());
    await createEmbeddings(knex);
    repository = new KnexEmbeddingProjectionGenerationRepository(knex);
  });

  afterEach(async () => {
    sandbox.restore();
    try {
      if (schema) await knex.raw("DROP SCHEMA ?? CASCADE", [schema]);
    } finally {
      schema = undefined;
      await knex.destroy();
    }
  });

  const targetInput = () => ({
    feature: "knowledge" as const,
    scopeKey: "timestamp-owner",
    space: createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE),
    sourceSchemaVersion: 1,
    chunkerVersion: 1,
    projectionVersion: 1,
  });

  it("preserves driver timestamp milliseconds, epoch zero and nullable lifecycle dates", async () => {
    const target = await repository.ensureTarget(targetInput());
    const startedAt = new Date("2026-10-22T10:20:30.123Z");
    const validatedAt = new Date(0);
    const activatedAt = new Date("2026-10-22T10:21:30.456Z");
    const retiredAt = new Date("2026-10-22T10:22:30.789Z");
    expect(target.buildingGeneration?.validatedAt).to.be.null;
    expect(target.buildingGeneration?.activatedAt).to.be.null;
    expect(target.buildingGeneration?.retiredAt).to.be.null;
    await knex("embedding_projection_generations").where({ id: target.buildingGeneration!.id })
      .update({ startedAt, validatedAt, activatedAt, retiredAt });
    const mapped = (await repository.getTarget("knowledge", "timestamp-owner"))!.buildingGeneration!;
    expect(mapped.startedAt.toISOString()).to.equal(startedAt.toISOString());
    expect(mapped.validatedAt?.toISOString()).to.equal(validatedAt.toISOString());
    expect(mapped.activatedAt?.toISOString()).to.equal(activatedAt.toISOString());
    expect(mapped.retiredAt?.toISOString()).to.equal(retiredAt.toISOString());
    expect((await repository.listTargets("knowledge"))[0].buildingGeneration?.startedAt.getTime()).to.equal(startedAt.getTime());
  });

  it("honors the exact activation soak boundary using the database driver's timestamp", async () => {
    const target = await repository.ensureTarget(targetInput());
    const startedAt = new Date("2026-10-22T10:20:30.123Z");
    await knex("embedding_projection_generations").where({ id: target.buildingGeneration!.id }).update({ startedAt });
    const clock = sandbox.stub(Date, "now").returns(startedAt.getTime() + 999);
    const activation = { feature: "knowledge" as const, scopeKey: "timestamp-owner", generationId: target.buildingGeneration!.id,
      requiredCount: 0, readyCount: 0, failedCount: 0, selfRetrievalValidated: true, activationSoakMs: 1_000 };
    expect(await repository.validateAndActivate(activation)).to.equal(false);
    expect((await repository.getTarget("knowledge", "timestamp-owner"))?.activeGeneration).to.be.null;
    clock.returns(startedAt.getTime() + 1_000);
    expect(await repository.validateAndActivate(activation)).to.equal(true);
    const active = (await repository.getTarget("knowledge", "timestamp-owner"))!.activeGeneration!;
    const stored = await knex("embedding_projection_generations").where({ id: active.id }).first();
    expect(active.validatedAt?.getTime()).to.equal(new Date(stored.validatedAt).getTime());
    expect(active.activatedAt?.getTime()).to.equal(new Date(stored.activatedAt).getTime());
    expect(await repository.validateAndActivate(activation)).to.equal(false);
  });

  it("reads database-generated default timestamps as UTC", async () => {
    const target = await repository.ensureTarget(targetInput());
    await knex("embedding_projection_generations").where({ id: target.buildingGeneration!.id })
      .update({ startedAt: knex.fn.now() });
    const before = Date.now();
    const mapped = (await repository.getTarget("knowledge", "timestamp-owner"))!.buildingGeneration!;
    expect(Math.abs(mapped.startedAt.getTime() - before)).to.be.lessThan(2_000);
  });

  it("creates a building generation and activates it only after complete validation", async () => {
    const space = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const target = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });

    expect(target.activeGeneration).to.be.null;
    expect(target.buildingGeneration).not.to.be.null;
    expect(await repository.validateAndActivate({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: target.buildingGeneration!.id,
      requiredCount: 2,
      readyCount: 1,
      failedCount: 0,
      selfRetrievalValidated: true,
    })).to.equal(false);
    expect(await repository.validateAndActivate({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: target.buildingGeneration!.id,
      requiredCount: 2,
      readyCount: 2,
      failedCount: 0,
      selfRetrievalValidated: true,
    })).to.equal(true);

    const activated = await repository.getTarget("knowledge", "user-1");
    expect(activated?.activeGeneration?.id).to.equal(target.buildingGeneration!.id);
    expect(activated?.buildingGeneration).to.be.null;
    const activatedEvents = await knex("embedding_projection_events").where({ eventType: "activated" })
      .count<{ count: string | number }[]>({ count: "*" }).first();
    expect(Number(activatedEvents?.count)).to.equal(1);
  });

  for (const [originalModel, desiredModel] of [
    [DEFAULT_EMBEDDING_PROFILE.model, "google/gemini-embedding-2"],
    ["google/gemini-embedding-2", "vertex/gemini-embedding-2"],
  ]) {
    it(`preserves the ${originalModel} index during reindexing to ${desiredModel} and supports rollback`, async () => {
      const original = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: originalModel });

      const first = await repository.ensureTarget({
        feature: "memory",
        scopeKey: "user-1",
        space: original,
        sourceSchemaVersion: 1,
        chunkerVersion: 1,
        projectionVersion: 1,
      });
      await repository.validateAndActivate({
        feature: "memory",
        scopeKey: "user-1",
        generationId: first.buildingGeneration!.id,
        requiredCount: 0,
        readyCount: 0,
        failedCount: 0,
        selfRetrievalValidated: true,
      });

      const desired = createEmbeddingSpace({
        ...DEFAULT_EMBEDDING_PROFILE,
        model: desiredModel,
      });

      expect(desired.dimension).to.equal(original.dimension);
      expect(desired.key).not.to.equal(original.key);

      const replacement = await repository.ensureTarget({
        feature: "memory",
        scopeKey: "user-1",
        space: desired,
        sourceSchemaVersion: 1,
        chunkerVersion: 1,
        projectionVersion: 1,
      });

      expect(replacement.activeGeneration?.embeddingSpaceKey).to.equal(original.key);
      expect(replacement.buildingGeneration?.embeddingSpaceKey).to.equal(desired.key);

      await repository.validateAndActivate({
        feature: "memory",
        scopeKey: "user-1",
        generationId: replacement.buildingGeneration!.id,
        requiredCount: 0,
        readyCount: 0,
        failedCount: 0,
        selfRetrievalValidated: true,
      });

      expect((await repository.getTarget("memory", "user-1"))?.activeGeneration?.embeddingSpaceKey).to.equal(desired.key);
      expect(await repository.rollback("memory", "user-1")).to.equal(true);
      expect((await repository.getTarget("memory", "user-1"))?.activeGeneration?.embeddingSpaceKey).to.equal(original.key);

      const rollbackEvents = await knex("embedding_projection_events").where({ eventType: "rolled_back" })
        .count<{ count: string | number }[]>({ count: "*" }).first();

      expect(Number(rollbackEvents?.count)).to.equal(1);
    });
  }

  it("rejects a projection whose generation and embedding space do not match", async () => {
    const openAi = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const google = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, id: "google", model: "google/gemini-embedding-2" });
    const target = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: openAi,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-2",
      space: google,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    await knex("users").insert({ id: "user-1" });
    await knex("embeddings").insert({
      id: "20000000-0000-4000-8000-000000000001",
      text: "hello",
      chunkIndex: 0,
      chunkGroupId: "30000000-0000-4000-8000-000000000001",
      contentHash: "a".repeat(64),
      userId: "user-1",
    });

    let rejected = false;
    try {
      await knex("embedding_projections").insert({
        embeddingId: "20000000-0000-4000-8000-000000000001",
        generationId: target.buildingGeneration!.id,
        userId: "user-1",
        embeddingSpaceKey: google.key,
        contentHash: "a".repeat(64),
      });
    } catch {
      rejected = true;
    }
    expect(rejected).to.equal(true);
  });

  it("retires a superseded build when the desired profile returns to the active space", async () => {
    const openAi = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const initial = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: openAi,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    await repository.validateAndActivate({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: initial.buildingGeneration!.id,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      selfRetrievalValidated: true,
    });
    const google = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, id: "google", model: "google/gemini-embedding-2" });
    const replacement = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: google,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    const supersededId = replacement.buildingGeneration!.id;

    const restored = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: openAi,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });

    expect(restored.activeGeneration?.embeddingSpaceKey).to.equal(openAi.key);
    expect(restored.buildingGeneration).to.be.null;
    expect(await knex("embedding_projection_generations").where({ id: supersededId }).first())
      .to.include({ status: "retired", failureCode: "superseded" });
  });

  it("retains rollback authority until expiry and then removes the unreferenced generation", async () => {
    const firstSpace = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const first = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: firstSpace,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    await repository.validateAndActivate({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: first.buildingGeneration!.id,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      selfRetrievalValidated: true,
    });

    const secondSpace = createEmbeddingSpace({
      ...DEFAULT_EMBEDDING_PROFILE,
      id: "googleTextRetrieval",
      model: "google/gemini-embedding-2",
    });
    const second = await repository.ensureTarget({
      feature: "knowledge",
      scopeKey: "user-1",
      space: secondSpace,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
    });
    await repository.validateAndActivate({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: second.buildingGeneration!.id,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      selfRetrievalValidated: true,
    });

    const retainedAt = new Date("2026-08-10T00:00:00.000Z");
    await knex("embedding_projection_generations")
      .where({ id: first.buildingGeneration!.id })
      .update({ retiredAt: retainedAt });
    expect(await repository.retireExpired(7, new Date("2026-08-16T23:59:59.000Z"))).to.equal(0);
    expect((await repository.getTarget("knowledge", "user-1"))?.previousGeneration?.id)
      .to.equal(first.buildingGeneration!.id);

    expect(await repository.retireExpired(7, new Date("2026-08-17T00:00:01.000Z"))).to.equal(1);
    const target = await repository.getTarget("knowledge", "user-1");
    expect(target?.activeGeneration?.id).to.equal(second.buildingGeneration!.id);
    expect(target?.previousGeneration).to.be.null;
    expect(await knex("embedding_projection_generations").where({ id: first.buildingGeneration!.id }).first())
      .to.be.undefined;
  });
});
