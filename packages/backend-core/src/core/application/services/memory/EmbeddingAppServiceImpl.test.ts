import { expect } from "chai";
import sinon from "sinon";
import { EmbeddingAppServiceImpl } from "./EmbeddingAppServiceImpl.js";
import { EmbeddingMapper } from "../../mappers/embeddings/EmbeddingMapper.js";
import { SimilarEmbedding } from "../../../domain/models/embeddings/SimilarEmbedding.js";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";

describe("EmbeddingAppServiceImpl", () => {
  let embeddingServiceStub: sinon.SinonStubbedInstance<EmbeddingServiceImpl>;
  let service: EmbeddingAppServiceImpl;

  beforeEach(() => {
    embeddingServiceStub = sinon.createStubInstance(EmbeddingServiceImpl);
    service = new EmbeddingAppServiceImpl(embeddingServiceStub);
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("createAndStoreEmbedding", () => {
    it("should create and store embeddings and return DTOs", async () => {
      const text = "hello world";
      const model = "test-model";
      const userId = "user1";
      const embeddings = [
        {
          id: "e1",
          text,
          embedding: [0.1, 0.2, 0.3],
          createdAt: new Date(),
          updatedAt: new Date(),
          userId,
        },
      ];
      embeddingServiceStub.createAndStoreEmbedding.resolves(embeddings);

      const result = await service.createAndStoreEmbedding(text, userId, model);
      expect(result).to.deep.equal(embeddings.map(EmbeddingMapper.toDto));
      expect(embeddingServiceStub.createAndStoreEmbedding.calledOnceWith(text, userId, model)).to.equal(true);
    });
  });

  describe("findSimilarEmbeddings", () => {
    it("should find similar embeddings", async () => {
      const query = "find me";
      const k = 3;
      const userId = "user2";
      const similarEmbeddings: SimilarEmbedding[] = [
        { text: "result1", score: 0.99, embedding: [0.5, 0.6, 0.7] },
        { text: "result2", score: 0.95, embedding: [0.4, 0.5, 0.6] },
      ];
      embeddingServiceStub.searchSimilarText.resolves(similarEmbeddings);

      const result = await service.findSimilarEmbeddings(query, k, userId);
      sinon.assert.calledOnceWithExactly(
        embeddingServiceStub.searchSimilarText,
        query,
        k,
        userId,
        { model: undefined, profile: undefined, dimension: undefined },
        undefined,
        undefined,
      );
      expect(result).to.deep.equal(similarEmbeddings);
    });
  });
});
