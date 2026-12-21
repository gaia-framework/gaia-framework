import { withinRun } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { MemorySearchRepository } from "../../../domain/ports/repositories/knowledge/MemorySearchRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { KnexMemorySearchRepository } from "../../../infrastructure/persistence/repositories/memory/KnexMemorySearchRepository.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { MemorySearchAppServiceImpl } from "./MemorySearchAppServiceImpl.js";

use(chaiAsPromised);

describe("MemorySearchAppServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<MemorySearchRepository>;
  let embeddings: sinon.SinonStubbedInstance<EmbeddingService>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let metrics: sinon.SinonStubbedInstance<MetricsService>;
  let service: MemorySearchAppServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(KnexMemorySearchRepository);
    repository.revalidate.callsFake(async (_userId, memories) => memories);
    embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
    metrics = sandbox.createStubInstance(TelemetryMetricsService);
    config.getOptional.withArgs("memory.search.semantic.mode").returns("auto");
    service = new MemorySearchAppServiceImpl(repository, embeddings, config, logger, metrics);
  });

  afterEach(() => sandbox.restore());

  it("combines lexical and semantic candidates without exposing weak filler", async () => {
    const lexical = { id: "lexical", userId: "user", content: "PowerShell" };
    const shared = { id: "shared", userId: "user", content: "Windows terminal" };
    repository.searchLexical.resolves([
      { memory: lexical, score: 3 },
      { memory: shared, score: 2 },
    ]);
    embeddings.createEmbedding.resolves([
      { text: "shell", embedding: [1, 0], chunkIndex: 0, model: "openai/text-embedding-3-small" },
    ]);
    repository.searchSemantic.resolves([{ memory: shared, score: 0.46 }]);

    const result = await service.search("user", { query: " shell ", maxResults: 8 });

    expect(result.mode).to.equal("hybrid");
    expect(result.memories.map(memory => memory.id)).to.deep.equal(["shared", "lexical"]);
    sinon.assert.calledOnceWithExactly(repository.searchLexical, "user", "shell", 24, PERSONAL_CONTEXT_SCOPE);
    sinon.assert.calledOnceWithExactly(repository.searchSemantic, {
      contextScope: PERSONAL_CONTEXT_SCOPE,
      userId: "user",
      generationId: undefined,
      embeddingSpaceKey: undefined,
      metric: "cosine",
      model: "openai/text-embedding-3-small",
      embedding: [1, 0],
      dimension: 2,
      minSimilarity: 0.35,
      limit: 24,
    });
  });

  it("returns lexical results without embedding when semantic search is disabled", async () => {
    config.getOptional.withArgs("memory.search.semantic.mode").returns("disabled");
    const memory = { id: "lexical", userId: "user", content: "PowerShell" };
    repository.searchLexical.resolves([{ memory, score: 1 }]);

    expect(await service.search("user", { query: "shell" })).to.deep.include({
      mode: "lexical",
      memories: [memory],
    });
    sinon.assert.notCalled(embeddings.createEmbedding);
    sinon.assert.notCalled(repository.searchSemantic);
  });

  it("does not fill results with semantic candidates below the relevance threshold", async () => {
    const weak = { id: "weak", userId: "user", content: "Unrelated" };
    repository.searchLexical.resolves([]);
    embeddings.createEmbedding.resolves([
      { text: "shell", embedding: [1, 0], chunkIndex: 0, model: "openai/text-embedding-3-small" },
    ]);
    repository.searchSemantic.resolves([{ memory: weak, score: 0.34 }]);

    expect((await service.search("user", { query: "shell" })).memories).to.deep.equal([]);
  });

  it("degrades automatic semantic failures to lexical results", async () => {
    const memory = { id: "lexical", userId: "user", content: "PowerShell" };
    repository.searchLexical.resolves([{ memory, score: 1 }]);
    embeddings.createEmbedding.rejects(new Error("provider unavailable"));

    const evidence: unknown[] = [];
    const result = await withinRun(() => service.search("user", { query: "shell" }), batch => {
      evidence.push(...batch.operations.filter(op => op.kind === "retrieval"));
    });

    expect(result).to.deep.include({ mode: "lexical", memories: [memory] });
    sinon.assert.calledOnce(logger.warn);
    expect(evidence[0]).to.include({ reason: "semantic_fallback", status: "lexical" });
    expect(JSON.stringify([evidence, logger.warn.firstCall.args])).not.to.match(/shell|provider unavailable|user/i);
  });

  it("propagates semantic failures in required mode", async () => {
    config.getOptional.withArgs("memory.search.semantic.mode").returns("required");
    repository.searchLexical.resolves([]);
    embeddings.createEmbedding.rejects(new Error("provider unavailable"));

    await expect(service.search("user", { query: "shell" })).to.be.rejectedWith("provider unavailable");
  });

  it("caps query and result settings at public safety limits", async () => {
    config.getOptional.withArgs("memory.search.semantic.mode").returns("disabled");
    config.getOptionalNumber.withArgs("memory.search.maxQueryCharacters").returns(50_000);
    config.getOptionalNumber.withArgs("memory.search.maxResults").returns(50_000);
    repository.searchLexical.resolves([]);

    await expect(service.search("user", { query: "x".repeat(513), maxResults: 50_000 }))
      .to.be.rejectedWith("cannot exceed 512");
  });

  it("validates the configured semantic model for worker startup", async () => {
    embeddings.resolveSpace.rejects(new Error("Embedding profile is not registered"));

    expect(await service.validateSemanticConfiguration()).to.equal(false);
    sinon.assert.calledOnce(logger.warn);

    config.getOptional.withArgs("memory.search.semantic.mode").returns("required");
    await expect(service.validateSemanticConfiguration()).to.be.rejectedWith("not registered");
  });
});
