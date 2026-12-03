import { expect } from "chai";
import * as chai from "chai";
import sinon from "sinon";
import { EmbeddingServiceImpl } from "./EmbeddingServiceImpl.js";
import { EmbeddingProviderRegistry } from "../../ports/ai/embedding/EmbeddingProviderRegistry.js";
import { EmbeddingRepository } from "../../ports/repositories/knowledge/EmbeddingRepository.js";
import { TextEmbedding, TextEmbeddingChunk } from "../../models/embeddings/TextEmbedding.js";
import { SimilarEmbedding } from "../../models/embeddings/SimilarEmbedding.js";
import { EmbeddingModelInfo } from "../../models/embeddings/EmbeddingModelInfo.js";
import { EmbeddingRepositoryImpl } from "../../../infrastructure/persistence/repositories/memory/EmbeddingRepositoryImpl.js";
import { EmbeddingProviderRegistryImpl } from "../../../infrastructure/ai/embedding/EmbeddingProviderRegistryImpl.js";
import chaiAsPromised from "chai-as-promised";
import {
  createEmbeddingSpace,
  DEFAULT_EMBEDDING_PROFILE,
  type EmbeddingRequest,
} from "../../models/embeddings/EmbeddingProfile.js";
chai.use(chaiAsPromised);

describe("EmbeddingServiceImpl", () => {
  let registryMock: sinon.SinonStubbedInstance<EmbeddingProviderRegistry>;
  let repositoryMock: sinon.SinonStubbedInstance<EmbeddingRepository>;
  let embeddingService: EmbeddingServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    registryMock = sandbox.createStubInstance(EmbeddingProviderRegistryImpl);
    repositoryMock = sandbox.createStubInstance(EmbeddingRepositoryImpl);

    embeddingService = new EmbeddingServiceImpl(registryMock, repositoryMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("embedInSpace cancellation", () => {
    for (const outcome of ["cancelled", "timeout"] as const) {
      it(`stops waiting for an uncooperative provider on ${outcome} without starting another chunk`, async () => {
        const controller = new AbortController();
        if (outcome === "timeout") sandbox.stub(AbortSignal, "timeout").returns(controller.signal);
        const space = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, dimension: 2 });
        let notifyStarted!: () => void;
        let release!: () => void;
        const started = new Promise<void>((resolve) => {
          notifyStarted = resolve;
        });
        const pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        const embed = sandbox.stub().callsFake(async (request: EmbeddingRequest) => {
          notifyStarted();
          await pending;
          return [{ text: request.text, space, embedding: [0.1, 0.2], chunkIndex: 0 }];
        });
        registryMock.getProvider.returns({
          id: space.provider,
          enabled: true,
          embed,
          createEmbedding: async () => [],
          getEmbeddingModels: () => [],
          isValidModel: () => true,
        });
        const operation = embeddingService.embedInSpace(
          "a".repeat(25_000), "document", space, outcome === "cancelled" ? controller.signal : undefined,
        ).then(() => null, (error: unknown) => error);
        await started;

        try {
          controller.abort();
          const result = await Promise.race([
            operation,
            new Promise<string>((resolve) => setTimeout(() => resolve("still pending"), 250)),
          ]);

          expect(result).to.have.property("code", `embedding_${outcome}`);
          release();
          await new Promise<void>((resolve) => setImmediate(resolve));
          sinon.assert.calledOnce(embed);
        } finally {
          release();
          await operation;
        }
      });
    }

    it("does not call the provider with an already aborted signal", async () => {
      const embed = sandbox.stub().resolves([]);
      registryMock.getProvider.returns({
        id: "openai",
        enabled: true,
        embed,
        createEmbedding: async () => [],
        getEmbeddingModels: () => [],
        isValidModel: () => true,
      });
      const controller = new AbortController();
      controller.abort();

      await expect(embeddingService.embedInSpace(
        "reference", "document", createEmbeddingSpace(DEFAULT_EMBEDDING_PROFILE), controller.signal,
      )).to.be.rejectedWith("Embedding generation was cancelled");

      sinon.assert.notCalled(embed);
    });
  });

  describe("createEmbedding", () => {
    it("should create embedding using default provider if no model is provided", async () => {
      const embedding = Array.from({ length: 1536 }, () => 0.1);
      registryMock.getAllModels.resolves([{
        id: "openai/text-embedding-3-small", providerModel: "text-embedding-3-small", displayName: "Small",
        provider: "openai", type: "embedding", defaultDimension: 1536, supportedDimensions: [1536], modalities: ["text"], supportedPurposes: ["document", "query"],
      }]);
      const provider = { enabled: true, embed: sinon.stub().callsFake(async (request: any) => [{ text: request.text, embedding, chunkIndex: 0, space: request.space }]) };
      registryMock.getProvider.withArgs("openai").returns(provider as any);

      const result = await embeddingService.createEmbedding("hello world");
      expect(result).to.have.length(1);
      expect(result[0]).to.include({ text: "hello world", chunkIndex: 0, model: "openai/text-embedding-3-small", dimension: 1536 });
      expect(result[0].embedding).to.deep.equal(embedding);
    });

    it("should create embedding using specified provider if model is provided", async () => {
      const model = "providerA/provider-model-1";
      const chunks: TextEmbeddingChunk[] = [
        { text: "foo", embedding: [0.3, 0.4], chunkIndex: 0, model }
      ];
      const models: EmbeddingModelInfo[] = [
        {
          id: model,
          providerModel: "provider-model-1",
          displayName: "Model 1",
          provider: "providerA",
          type: "embedding",
          defaultDimension: 2,
          supportedDimensions: [2],
          modalities: ["text"],
          supportedPurposes: ["document", "query"],
        }
      ];
      registryMock.getAllModels.resolves(models);
      registryMock.getProvider.withArgs("providerA").returns({
        enabled: true,
        embed: sinon.stub().callsFake(async (request: any) => [{ text: request.text, embedding: [0.3, 0.4], chunkIndex: 0, space: request.space }]),
      } as any);

      const result = await embeddingService.createEmbedding("foo", model);
      expect(result).to.deep.equal([{ ...chunks[0], dimension: 2, embeddingSpaceKey: result[0].embeddingSpaceKey }]);
    });

    it("should throw error if model is not supported", async () => {
      const model = "unsupported-model";
      registryMock.getAllModels.resolves([]);
      await expect(embeddingService.createEmbedding("bar", model)).to.be.rejectedWith("The requested embedding model is not available.");
    });
  });

  describe("createAndStoreEmbedding", () => {
    it("does not persist a late embedding result after cancellation", async () => {
      const controller = new AbortController();
      sandbox.stub(embeddingService, "createEmbedding").callsFake(async () => {
        controller.abort();
        return [{ text: "reference", embedding: [0.1, 0.2], chunkIndex: 0 }];
      });

      await expect(embeddingService.createAndStoreEmbedding(
        "reference", "owner", undefined, undefined, undefined, controller.signal,
      )).to.be.rejectedWith("Knowledge import was cancelled");

      sinon.assert.notCalled(repositoryMock.saveEmbedding);
      sinon.assert.notCalled(repositoryMock.saveEmbeddingSet);
    });

    it("should create and store embeddings", async () => {
      const text = "baz";
      const model = "embedding-model-2";
      const userId = "user123";
      const chunkGroupIdPattern = /^[0-9a-fA-F-]{36}$/;
      const chunks: TextEmbeddingChunk[] = [
        { text, embedding: [0.5, 0.6], chunkIndex: 0, model }
      ];
      const storedEmbedding: TextEmbedding = {
        id: "embed1",
        text,
        embedding: [0.5, 0.6],
        chunkIndex: 0,
        chunkGroupId: "123e4567-e89b-12d3-a456-426614174000",
        createdAt: new Date(),
        updatedAt: new Date(),
        userId
      };
      sandbox.stub(embeddingService, "createEmbedding").resolves(chunks);
      repositoryMock.saveEmbedding.resolves(storedEmbedding);

      const result = await embeddingService.createAndStoreEmbedding(text, userId, model);
      expect(result).to.have.lengthOf(1);
      expect(result[0].text).to.equal(text);
      expect(result[0].userId).to.equal(userId);
      expect(result[0].chunkIndex).to.equal(0);
      expect(result[0].embedding).to.deep.equal([0.5, 0.6]);
      expect(result[0].chunkGroupId).to.match(chunkGroupIdPattern);
    });
  });

  describe("findSimilarEmbeddings", () => {
    it("should find similar embeddings", async () => {
      const embedding = [0.7, 0.8];
      const k = 2;
      const userId = "user456";
      const similar: SimilarEmbedding[] = [
        { 
          text: "similar1",
          score: 0.99,
          embedding: [0.7, 0.8],
          chunkIndex: 0,
          chunkGroupId: "group1"
        }
      ];
      repositoryMock.findSimilarEmbeddings.resolves(similar);

      const result = await embeddingService.findSimilarEmbeddings(embedding, k, userId);
      expect(result).to.deep.equal(similar);
      sinon.assert.calledOnceWithExactly(repositoryMock.findSimilarEmbeddings, embedding, k, userId, { version: 1, projectId: null, mode: "default" });
    });
  });

  describe("getModels", () => {
    it("should get models from registry", async () => {
      const models: EmbeddingModelInfo[] = [
        {
          id: "embedding-model-3",
          providerModel: "provider-model-3",
          displayName: "Model 3",
          provider: "providerB",
          type: "embedding",
          dimension: 768
        }
      ];
      registryMock.getAllModels.resolves(models);

      const result = await embeddingService.getModels();
      expect(result).to.deep.equal(models);
    });
  });
});
