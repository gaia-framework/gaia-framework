import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { MemoryEmbeddingProjectionLease } from "../../../domain/models/memories/MemoryEmbeddingProjection.js";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { KnexMemoryEmbeddingProjectionRepository } from "../../../infrastructure/persistence/repositories/memory/KnexMemoryEmbeddingProjectionRepository.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { MemoryEmbeddingIndexer } from "./MemoryEmbeddingIndexer.js";
import { MemoryEmbeddingIndexerImpl } from "./MemoryEmbeddingIndexerImpl.js";
import { MemoryIndexingWorkerImpl } from "./MemoryIndexingWorkerImpl.js";
import { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import { KnexEmbeddingProjectionGenerationRepository } from "../../../infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../domain/models/embeddings/EmbeddingProfile.js";

describe("MemoryIndexingWorkerImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<MemoryEmbeddingProjectionRepository>;
  let indexer: sinon.SinonStubbedInstance<MemoryEmbeddingIndexer>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let metrics: sinon.SinonStubbedInstance<MetricsService>;
  let generations: sinon.SinonStubbedInstance<EmbeddingProjectionGenerationRepository>;
  let worker: MemoryIndexingWorkerImpl;
  const lease: MemoryEmbeddingProjectionLease = {
    memoryId: "memory",
    userId: "user",
    content: "PowerShell",
    contentHash: "hash",
    generationId: "10000000-0000-4000-8000-000000000001",
    embeddingSpaceKey: createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE).key,
    model: "openai/text-embedding-3-small",
    attemptCount: 1,
    leaseToken: "lease",
    recoveredLease: false,
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(KnexMemoryEmbeddingProjectionRepository);
    indexer = sandbox.createStubInstance(MemoryEmbeddingIndexerImpl);
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
    metrics = sandbox.createStubInstance(TelemetryMetricsService);
    generations = sandbox.createStubInstance(KnexEmbeddingProjectionGenerationRepository);
    const space = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const generation = {
      id: lease.generationId,
      feature: "memory" as const,
      scopeKey: "user",
      profileId: space.id,
      embeddingSpaceKey: space.key,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
      status: "active" as const,
      requiredCount: 1,
      readyCount: 1,
      failedCount: 0,
      startedAt: new Date("2026-01-01T00:00:00Z"),
    };
    generations.listTargets.resolves([{ feature: "memory", scopeKey: "user", desiredProfileId: space.id, activeGeneration: generation, buildingGeneration: null, previousGeneration: null }]);
    generations.getSpace.resolves(space);
    repository.ensurePendingProjections.resolves(0);
    repository.claimPendingProjections.resolves([lease]);
    repository.getProjectionStats.resolves({ pending: 0, processing: 0, ready: 1, failed: 0 });
    worker = new MemoryIndexingWorkerImpl(repository, indexer, config, logger, metrics, generations);
  });

  afterEach(() => sandbox.restore());

  it("does not query projection rows with a model name when no memory generation exists", async () => {
    generations.listTargets.resolves([]);

    expect(await worker.runCycle(new Date("2026-01-01T00:00:00Z"))).to.deep.equal({
      reconciled: 0,
      claimed: 0,
      completed: 0,
      failed: 0,
      staleCompletions: 0,
    });
    sinon.assert.notCalled(repository.ensurePendingProjections);
    sinon.assert.notCalled(repository.claimPendingProjections);
  });

  it("counts successful and stale lease completions separately", async () => {
    indexer.index.resolves(true);
    expect(await worker.runCycle(new Date("2026-01-01T00:00:00Z"))).to.deep.equal({
      reconciled: 0,
      claimed: 1,
      completed: 1,
      failed: 0,
      staleCompletions: 0,
    });

    indexer.index.resolves(false);
    expect((await worker.runCycle(new Date("2026-01-01T00:00:00Z"))).staleCompletions).to.equal(1);
  });

  it("uses bounded exponential retry without storing raw provider errors", async () => {
    const now = new Date("2026-01-01T00:00:00Z");
    indexer.index.rejects(new Error("secret provider payload"));
    repository.failProjection.resolves(true);

    const result = await worker.runCycle(now);

    expect(result.failed).to.equal(1);
    sinon.assert.calledOnceWithExactly(repository.failProjection, {
      memoryId: "memory",
      generationId: lease.generationId,
      model: "openai/text-embedding-3-small",
      contentHash: "hash",
      leaseToken: "lease",
      errorCode: "embedding_provider_error",
      nextAttemptAt: new Date("2026-01-01T00:00:05Z"),
      failed: false,
    });
    expect(JSON.stringify(logger.warn.args)).not.to.contain("secret provider payload");
  });

  it("parks repeatedly failing projections for delayed reconciliation", async () => {
    config.getOptionalNumber.withArgs("memory.indexing.maxAttempts").returns(8);
    repository.claimPendingProjections.resolves([{ ...lease, attemptCount: 8 }]);
    indexer.index.rejects(new Error("provider unavailable"));
    repository.failProjection.resolves(true);
    const now = new Date("2026-01-01T00:00:00Z");

    await worker.runCycle(now);

    expect(repository.failProjection.firstCall.args[0]).to.deep.include({
      failed: true,
      nextAttemptAt: new Date("2026-01-01T06:00:00Z"),
    });
  });

  it("renews a slow indexing lease before the provider call completes", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config.getOptionalNumber.withArgs("memory.indexing.leaseDurationMs").returns(300);
    repository.renewProjectionLease.resolves(true);
    let complete!: (value: boolean) => void;
    indexer.index.returns(new Promise(resolve => {
      complete = resolve;
    }));

    const cycle = worker.runCycle(new Date());
    await clock.tickAsync(101);

    sinon.assert.calledOnce(repository.renewProjectionLease);
    complete(true);
    const result = await cycle;
    expect(result.completed).to.equal(1);
    expect(result.failed).to.equal(0);
  });

  it("treats confirmed lease loss as stale without recording a provider failure", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config.getOptionalNumber.withArgs("memory.indexing.leaseDurationMs").returns(300);
    repository.renewProjectionLease.resolves(false);
    indexer.index.callsFake(async (_lease, signal) => await new Promise<boolean>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));

    const cycle = worker.runCycle(new Date());
    await clock.tickAsync(101);
    const result = await cycle;

    expect(result).to.deep.include({ completed: 0, failed: 0, staleCompletions: 1 });
    sinon.assert.notCalled(repository.failProjection);
  });
});
