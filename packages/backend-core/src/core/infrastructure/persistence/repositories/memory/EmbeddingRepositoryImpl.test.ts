import { expect } from "chai";
import sinon from "sinon";
import { EmbeddingRepositoryImpl } from "./EmbeddingRepositoryImpl.js";
import { EmbeddingsDao } from "../../dao/EmbeddingsDao.js";
import { TextEmbedding } from "../../../../domain/models/embeddings/TextEmbedding.js";
import { SimilarEmbedding } from "../../../../domain/models/embeddings/SimilarEmbedding.js";
import { KnexEmbeddingsDao } from "../../dao/knex/KnexEmbeddingsDao.js";

describe("EmbeddingRepositoryImpl", () => {
  let embeddingsDaoMock: sinon.SinonStubbedInstance<EmbeddingsDao>;
  let repository: EmbeddingRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    embeddingsDaoMock = sandbox.createStubInstance(KnexEmbeddingsDao);
    repository = new EmbeddingRepositoryImpl(embeddingsDaoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("saveEmbedding", () => {
    it("should save an embedding", async () => {
      const embeddingData = {
        text: "example text",
        embedding: [0.1, 0.2, 0.3],
        userId: "user1",
        chunkIndex: 0,
        chunkGroupId: "group1",
        model: "modelA"
      };
      const savedEmbedding: TextEmbedding = {
        id: "embed1",
        text: embeddingData.text,
        embedding: embeddingData.embedding,
        userId: embeddingData.userId,
        chunkIndex: embeddingData.chunkIndex,
        chunkGroupId: embeddingData.chunkGroupId,
        createdAt: new Date(),
        updatedAt: new Date()
      };
      embeddingsDaoMock.create.resolves(savedEmbedding);

      const result = await repository.saveEmbedding(
        embeddingData.text,
        embeddingData.embedding,
        embeddingData.userId,
        embeddingData.chunkIndex,
        embeddingData.chunkGroupId,
        embeddingData.model
      );

      expect(result).to.equal(savedEmbedding);
      sinon.assert.calledOnceWithExactly(embeddingsDaoMock.create, {
        text: embeddingData.text,
        embedding: embeddingData.embedding,
        userId: embeddingData.userId,
        chunkIndex: embeddingData.chunkIndex,
        chunkGroupId: embeddingData.chunkGroupId,
        model: embeddingData.model
      });
    });
  });

  describe("findSimilarEmbeddings", () => {
    it("should find similar embeddings", async () => {
      const embedding = [0.1, 0.2, 0.3];
      const k = 2;
      const userId = "user1";
      const similarEmbeddings: SimilarEmbedding[] = [
        {
          text: "similar text 1",
          score: 0.95,
          embedding: [0.1, 0.2, 0.3],
          chunkIndex: 0,
          chunkGroupId: "group1"
        },
        {
          text: "similar text 2",
          score: 0.90,
          embedding: [0.1, 0.2, 0.3],
          chunkIndex: 1,
          chunkGroupId: "group1"
        }
      ];
      embeddingsDaoMock.findSimilar.resolves(similarEmbeddings);

      const result = await repository.findSimilarEmbeddings(embedding, k, userId);

      expect(result).to.equal(similarEmbeddings);
      sinon.assert.calledOnceWithExactly(embeddingsDaoMock.findSimilar, embedding, k, userId, undefined);
    });
  });
});