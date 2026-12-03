import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../domain/models/embeddings/EmbeddingProfile.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import type { EmbeddingRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingRepository.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { EmbeddingIndexingWorkerImpl } from "./EmbeddingIndexingWorkerImpl.js";

describe("EmbeddingIndexingWorkerImpl", () => {
  it("builds and atomically activates a complete knowledge generation", async () => {
    const space = createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE);
    const generation = {
      id: "generation-1",
      feature: "knowledge" as const,
      scopeKey: "user-1",
      profileId: space.id,
      embeddingSpaceKey: space.key,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
      status: "building" as const,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      startedAt: new Date(),
      validatedAt: null,
      activatedAt: null,
      retiredAt: null,
      failureCode: null,
    };
    const generations = {
      listTargets: sinon.stub().resolves([{
        feature: "knowledge",
        scopeKey: "user-1",
        desiredProfileId: space.id,
        activeGeneration: null,
        buildingGeneration: generation,
        previousGeneration: null,
      }]),
      getSpace: sinon.stub().resolves(space),
      validateAndActivate: sinon.stub().resolves(true),
    } as unknown as EmbeddingProjectionGenerationRepository;
    const lease = {
      embeddingId: "embedding-1",
      generationId: generation.id,
      userId: "user-1",
      embeddingSpaceKey: space.key,
      text: "hello",
      contentHash: "a".repeat(64),
      leaseToken: "lease-1",
      attemptCount: 1,
    };
    const embeddings = {
      reconcileGeneration: sinon.stub().resolves(1),
      claimPendingGeneration: sinon.stub().resolves([lease]),
      completeGenerationProjection: sinon.stub().resolves(true),
      getGenerationCoverage: sinon.stub().resolves({ requiredCount: 1, readyCount: 1, failedCount: 0 }),
      getReadyGenerationSample: sinon.stub().resolves({ embeddingId: "embedding-1", embedding: [1, 0], embeddingSpaceKey: space.key }),
      validateGenerationSelfRetrieval: sinon.stub().resolves(true),
    } as unknown as EmbeddingRepository;
    const embeddingService = {
      embedInSpace: sinon.stub().resolves([{ text: "hello", embedding: [1, 0], chunkIndex: 0, space }]),
    } as unknown as EmbeddingService;
    const config = {
      getOptionalNumber: sinon.stub().callsFake((key: string) => key.endsWith("batchSize") ? 50 : key.endsWith("leaseMs") ? 120_000 : key.endsWith("maxAttempts") ? 8 : 0),
    } as unknown as ConfigService;
    const logger = { info: sinon.stub() } as unknown as LoggerService;
    const metrics = { incrementCounter: sinon.stub(), setGauge: sinon.stub() } as unknown as MetricsService;
    const worker = new EmbeddingIndexingWorkerImpl(generations, embeddings, embeddingService, config, logger, metrics);

    const result = await worker.runCycle(new Date("2026-08-17T00:00:00Z"));

    expect(result).to.deep.equal({ reconciled: 1, claimed: 1, completed: 1, failed: 0, staleCompletions: 0, activated: 1 });
    expect((embeddings.completeGenerationProjection as sinon.SinonStub).calledOnce).to.equal(true);
    const activate = generations.validateAndActivate as sinon.SinonStub;
    expect(activate.calledOnce).to.equal(true);
    expect(activate.firstCall.args[0]).to.deep.include({
      feature: "knowledge",
      scopeKey: "user-1",
      generationId: generation.id,
      requiredCount: 1,
      readyCount: 1,
      failedCount: 0,
      selfRetrievalValidated: true,
    });
  });
});
