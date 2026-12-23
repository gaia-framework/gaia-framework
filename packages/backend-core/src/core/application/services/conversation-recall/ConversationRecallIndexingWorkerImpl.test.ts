import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallEmbeddingLease } from "../../../domain/models/conversation-recall/ConversationRecall.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { KnexConversationRecallIndexRepository } from "../../../infrastructure/persistence/repositories/conversation-recall/KnexConversationRecallIndexRepository.js";
import { TiktokenConversationRecallTokenCounter } from "../../../infrastructure/services/conversation-recall/TiktokenConversationRecallTokenCounter.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { ConversationRecallIndexingWorkerImpl } from "./ConversationRecallIndexingWorkerImpl.js";
import { KnexEmbeddingProjectionGenerationRepository } from "../../../infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js";
import { createEmbeddingSpace } from "../../../domain/models/embeddings/EmbeddingProfile.js";

describe("ConversationRecallIndexingWorkerImpl lease authority", () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<KnexConversationRecallIndexRepository>;
  let embeddings: sinon.SinonStubbedInstance<EmbeddingServiceImpl>;
  let generations: sinon.SinonStubbedInstance<KnexEmbeddingProjectionGenerationRepository>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let worker: ConversationRecallIndexingWorkerImpl;
  const space = createEmbeddingSpace({
    id: "test",
    model: "openai/text-embedding-3-small",
    dimension: 2,
    modality: "text",
    metric: "cosine",
    normalization: "provider",
    documentProfile: "retrieval_document",
    queryProfile: "retrieval_query",
    profileVersion: 1,
  });
  const lease: ConversationRecallEmbeddingLease = {
    chunkId: "chunk-1",
    conversationId: "conversation-1",
    generationId: "generation-1",
    embeddingSpaceKey: space.key,
    embeddingKey: "generation-1",
    model: "openai/text-embedding-3-small",
    contentHash: "hash-1",
    embeddingText: "hello",
    attemptCount: 1,
    leaseToken: "lease-1",
    recoveredLease: false,
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(KnexConversationRecallIndexRepository);
    embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
    generations = sandbox.createStubInstance(KnexEmbeddingProjectionGenerationRepository);
    config = sandbox.createStubInstance(ConfigService);
    repository.reconcileEligibleConversations.resolves(0);
    repository.deleteUnneededProjections.resolves(0);
    repository.claimDirtyConversations.resolves([]);
    repository.reconcileEmbeddingProjections.resolves(1);
    repository.claimPendingEmbeddings.resolves([lease]);
    repository.canProcessEmbedding.resolves(true);
    repository.publishReadySemanticRevisions.resolves(0);
    repository.getStats.resolves({
      dirty: 0,
      processing: 0,
      embeddingPending: 0,
      embeddingReady: 1,
      embeddingFailed: 0,
    });
    embeddings.getModels.resolves([{
      id: "openai/text-embedding-3-small",
      providerModel: "text-embedding-3-small",
      displayName: "Text Embedding 3 Small",
      provider: "openai",
      type: "embedding",
      dimension: 2,
    }]);
    embeddings.resolveSpace.resolves(space);
    generations.ensureTarget.resolves({
      feature: "conversation-recall",
      scopeKey: "primary",
      desiredProfileId: "test",
      activeGeneration: {
        id: "generation-1",
        feature: "conversation-recall",
        scopeKey: "primary",
        profileId: "test",
        embeddingSpaceKey: space.key,
        sourceSchemaVersion: 1,
        chunkerVersion: 1,
        projectionVersion: 1,
        status: "active",
        requiredCount: 1,
        readyCount: 1,
        failedCount: 0,
        startedAt: new Date("2026-01-01T00:00:00Z"),
      },
    });
    generations.getSpace.resolves(space);
    worker = new ConversationRecallIndexingWorkerImpl(
      repository,
      new TiktokenConversationRecallTokenCounter(),
      embeddings,
      config,
      sandbox.createStubInstance(WinstonLoggerService),
      sandbox.createStubInstance(TelemetryMetricsService),
      generations,
    );
  });

  afterEach(() => sandbox.restore());

  it("rechecks eligibility before dispatching a queued batch after an opt-out", async () => {
    repository.claimPendingEmbeddings.resolves(Array.from({ length: 5 }, (_, n) => ({
      ...lease, chunkId: "chunk-" + n,
    })));
    repository.canProcessEmbedding.onCall(4).resolves(false);
    repository.completeEmbedding.resolves(true);
    embeddings.embedInSpace.resolves([{ text: "hello", embedding: [1, 2], chunkIndex: 0, space }]);
    const result = await worker.runCycle();
    sinon.assert.callCount(repository.canProcessEmbedding, 5);
    sinon.assert.callCount(embeddings.embedInSpace, 4);
    expect(result.staleCompletions).to.equal(1);
  });

  it("renews a slow embedding lease and publishes once", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config.getOptionalNumber.withArgs("conversationRecall.indexing.leaseDurationMs").returns(300);
    repository.renewEmbeddingLease.resolves(true);
    repository.completeEmbedding.resolves(true);
    let complete!: () => void;
    embeddings.embedInSpace.returns(new Promise(resolve => {
      complete = () => resolve([{ text: "hello", embedding: [1, 2], chunkIndex: 0, space }]);
    }));

    const cycle = worker.runCycle(new Date());
    await clock.tickAsync(101);

    sinon.assert.calledOnce(repository.renewEmbeddingLease);
    complete();
    const result = await cycle;
    expect(result.embeddingsCompleted).to.equal(1);
    expect(result.failed).to.equal(0);
  });

  it("does not fail or publish after an embedding lease is lost", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config.getOptionalNumber.withArgs("conversationRecall.indexing.leaseDurationMs").returns(300);
    repository.renewEmbeddingLease.resolves(false);
    embeddings.embedInSpace.callsFake(async (_text, _purpose, _space, signal) => await new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));

    const cycle = worker.runCycle(new Date());
    await clock.tickAsync(101);
    const result = await cycle;

    expect(result).to.deep.include({ embeddingsCompleted: 0, failed: 0, staleCompletions: 1 });
    sinon.assert.notCalled(repository.completeEmbedding);
    sinon.assert.notCalled(repository.failEmbedding);
  });
});
