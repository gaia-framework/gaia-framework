import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { EmbeddingsController } from "./EmbeddingsController.js";
import { EmbeddingAppService } from "../../../../../application/services/memory/EmbeddingAppService.js";
import { EmbeddingDto } from "../../../../../application/dtos/embeddings/responses/EmbeddingDto.js";
import { CreateEmbeddingDto } from "../../../../../application/dtos/embeddings/requests/CreateEmbeddingDto.js";
import { FindSimilarEmbeddingsDto } from "../../../../../application/dtos/embeddings/requests/FindSimilarEmbeddingsDto.js";
import { SimilarEmbedding } from "../../../../../domain/models/embeddings/SimilarEmbedding.js";
import { EmbeddingAppServiceImpl } from "../../../../../application/services/memory/EmbeddingAppServiceImpl.js";
import { EmbeddingFailure } from "../../../../../domain/models/embeddings/EmbeddingFailure.js";

describe("EmbeddingsController", () => {
  let sandbox: sinon.SinonSandbox;
  let embeddingAppServiceStub: sinon.SinonStubbedInstance<EmbeddingAppService>;
  let controller: EmbeddingsController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    embeddingAppServiceStub = sandbox.createStubInstance<EmbeddingAppService>(EmbeddingAppServiceImpl);
    controller = new EmbeddingsController(embeddingAppServiceStub);

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    if (typeof res.off !== "function") res.off = sinon.stub() as any;
    sinon.stub(res, "status").callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, "json").callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("createAndStoreEmbedding", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      req.body = { text: "hello", model: "modelA" } as CreateEmbeddingDto;
      await controller.createAndStoreEmbedding(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return 400 if validation fails", async () => {
      req.userId = "user1";
      req.body = { text: 123, model: "modelA" } as unknown as CreateEmbeddingDto;
      await controller.createAndStoreEmbedding(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({ error: "Invalid embedding request.", code: "embedding_invalid_request" });
    });

    it("should call appService and return embeddings", async () => {
      req.userId = "user1";
      req.body = { text: "hello", model: "modelA" } as CreateEmbeddingDto;
      const embeddings: EmbeddingDto[] = [
        {
          id: "id1",
          text: "hello",
          embedding: [0.1, 0.2],
          createdAt: new Date(),
          updatedAt: new Date(),
          userId: "user1"
        }
      ];
      embeddingAppServiceStub.createAndStoreEmbedding.resolves(embeddings);

      await controller.createAndStoreEmbedding(req as any, res as any);

      expect(embeddingAppServiceStub.createAndStoreEmbedding.calledOnceWith("hello", "user1", "modelA")).to.equal(true);
      expect(res.statusCode).to.equal(201);
      expect(res._getJSON.embeddings).to.deep.equal(embeddings);
    });

    it("should handle errors and return 500", async () => {
      req.userId = "user1";
      req.body = { text: "hello", model: "modelA" } as CreateEmbeddingDto;
      embeddingAppServiceStub.createAndStoreEmbedding.rejects(new Error("fail"));

      await controller.createAndStoreEmbedding(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({ error: "Embedding operation failed.", code: "embedding_failed" });
    });

    it("maps typed provider failures without exposing their cause", async () => {
      req.userId = "user1";
      req.body = { text: "hello" } as CreateEmbeddingDto;
      embeddingAppServiceStub.createAndStoreEmbedding.rejects(new EmbeddingFailure(
        "embedding_rate_limited",
        "Embedding provider rate limit reached.",
        true,
        { cause: new Error("provider response with secret") },
      ));

      await controller.createAndStoreEmbedding(req as any, res as any);

      expect(res.statusCode).to.equal(429);
      expect(res._getJSON).to.deep.equal({
        error: "Embedding provider rate limit reached.",
        code: "embedding_rate_limited",
        retryable: true,
      });
    });
  });

  describe("findSimilarEmbeddings", () => {
    it("should return 401 if userId is missing", async () => {
      req.userId = undefined;
      req.body = { query: "hello", k: 5 } as FindSimilarEmbeddingsDto;
      await controller.findSimilarEmbeddings(req as any, res as any);
      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.equal("Unauthorized: Missing userId");
    });

    it("should return 400 if validation fails", async () => {
      req.userId = "user1";
      req.body = { query: 123, k: "notANumber" } as unknown as FindSimilarEmbeddingsDto;
      await controller.findSimilarEmbeddings(req as any, res as any);
      expect(res.statusCode).to.equal(400);
      expect(res._getJSON).to.deep.equal({ error: "Invalid embedding search request.", code: "embedding_invalid_request" });
    });

    it("should call appService and return similar embeddings", async () => {
      req.userId = "user1";
      req.body = { query: "hello", k: 5 } as FindSimilarEmbeddingsDto;
      const similarEmbeddings: SimilarEmbedding[] = [
        {
          text: "hello world",
          score: 0.99,
          embedding: [0.3, 0.4],
          chunkIndex: 1,
          chunkGroupId: "group1"
        }
      ];
      embeddingAppServiceStub.findSimilarEmbeddings.resolves(similarEmbeddings);

      await controller.findSimilarEmbeddings(req as any, res as any);

      expect(embeddingAppServiceStub.findSimilarEmbeddings.calledOnceWith("hello", 5, "user1")).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(similarEmbeddings);
    });

    it("should handle errors and return 500", async () => {
      req.userId = "user1";
      req.body = { query: "hello", k: 5 } as FindSimilarEmbeddingsDto;
      embeddingAppServiceStub.findSimilarEmbeddings.rejects(new Error("fail"));

      await controller.findSimilarEmbeddings(req as any, res as any);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON).to.deep.equal({ error: "Embedding operation failed.", code: "embedding_failed" });
    });
  });
});
