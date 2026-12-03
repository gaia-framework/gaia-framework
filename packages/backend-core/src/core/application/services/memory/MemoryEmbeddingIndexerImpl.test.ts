import { expect } from "chai";
import sinon from "sinon";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { KnexMemoryEmbeddingProjectionRepository } from "../../../infrastructure/persistence/repositories/memory/KnexMemoryEmbeddingProjectionRepository.js";
import { MemoryEmbeddingIndexerImpl } from "./MemoryEmbeddingIndexerImpl.js";
import { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import { KnexEmbeddingProjectionGenerationRepository } from "../../../infrastructure/persistence/repositories/memory/KnexEmbeddingProjectionGenerationRepository.js";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from "../../../domain/models/embeddings/EmbeddingProfile.js";

describe("MemoryEmbeddingIndexerImpl", () => {
  it("stores one normalized centroid through the active projection lease", async () => {
    const sandbox = sinon.createSandbox();
    const repository: sinon.SinonStubbedInstance<MemoryEmbeddingProjectionRepository> =
      sandbox.createStubInstance(KnexMemoryEmbeddingProjectionRepository);
    const embeddings: sinon.SinonStubbedInstance<EmbeddingService> =
      sandbox.createStubInstance(EmbeddingServiceImpl);
    const generations: sinon.SinonStubbedInstance<EmbeddingProjectionGenerationRepository> =
      sandbox.createStubInstance(KnexEmbeddingProjectionGenerationRepository);
    const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, id: "test", model: "test/model", dimension: 2 });
    generations.getSpace.resolves(space);
    embeddings.embedInSpace.resolves([
      { text: "one", embedding: [1, 0], chunkIndex: 0, space },
      { text: "two", embedding: [0, 1], chunkIndex: 1, space },
    ]);
    repository.completeProjection.resolves(true);
    const service = new MemoryEmbeddingIndexerImpl(repository, embeddings, generations);
    const abortController = new AbortController();

    expect(await service.index({
      memoryId: "memory",
      userId: "user",
      content: "content",
      contentHash: "hash",
      generationId: "10000000-0000-4000-8000-000000000001",
      embeddingSpaceKey: space.key,
      model: "test/model",
      attemptCount: 1,
      leaseToken: "lease",
      recoveredLease: false,
    }, abortController.signal)).to.equal(true);

    sinon.assert.calledOnceWithExactly(
      embeddings.embedInSpace,
      "content",
      "document",
      space,
      abortController.signal,
    );
    const completion = repository.completeProjection.firstCall.args[0];
    expect(completion).to.include({
      memoryId: "memory",
      model: "test/model",
      generationId: "10000000-0000-4000-8000-000000000001",
      embeddingSpaceKey: space.key,
      contentHash: "hash",
      leaseToken: "lease",
      dimension: 2,
    });
    expect(completion.embedding[0]).to.be.closeTo(Math.SQRT1_2, 1e-12);
    expect(completion.embedding[1]).to.be.closeTo(Math.SQRT1_2, 1e-12);
    sandbox.restore();
  });
});
