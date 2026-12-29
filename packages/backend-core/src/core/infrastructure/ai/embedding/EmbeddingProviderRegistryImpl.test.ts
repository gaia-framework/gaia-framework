import { expect } from "chai";
import sinon from "sinon";
import { EmbeddingProviderRegistryImpl } from "./EmbeddingProviderRegistryImpl.js";
import { EmbeddingModelProvider } from "../../../domain/ports/ai/embedding/EmbeddingModelProvider.js";
import { EmbeddingModelInfo } from "../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { OpenAIEmbeddingService } from "./providers/openai/OpenAIEmbeddingService.js";
import { GoogleAIEmbeddingService } from "./providers/google/GoogleAIEmbeddingService.js";

describe("EmbeddingProviderRegistryImpl", () => {
  let providerA: sinon.SinonStubbedInstance<EmbeddingModelProvider>;
  let providerB: sinon.SinonStubbedInstance<EmbeddingModelProvider>;
  let registry: EmbeddingProviderRegistryImpl;

  beforeEach(() => {
    providerA = sinon.createStubInstance<EmbeddingModelProvider>(OpenAIEmbeddingService);
    (providerA as any).id = "openai";
    (providerA as any).enabled = true;
    providerA.getEmbeddingModels.returns([
      {
        id: "openai/embedding-ada-002",
        providerModel: "embedding-ada-002",
        displayName: "Ada Embedding",
        provider: "openai",
        type: "embedding",
        dimension: 1536,
      } as EmbeddingModelInfo,
    ]);
    providerA.isValidModel.returns(true);

    providerB = sinon.createStubInstance<EmbeddingModelProvider>(GoogleAIEmbeddingService);
    (providerB as any).id = "google";
    (providerB as any).enabled = true;
    providerB.getEmbeddingModels.returns([
      {
        id: "google/text-embedding",
        providerModel: "text-embedding",
        displayName: "Google Text Embedding",
        provider: "google",
        type: "embedding",
        dimension: 1024,
      } as EmbeddingModelInfo,
    ]);
    providerB.isValidModel.returns(false);

    registry = new EmbeddingProviderRegistryImpl([providerA, providerB]);
  });

  describe("getProvider", () => {
    it("should return the correct provider by identifier", () => {
      const result = registry.getProvider("openai");
      expect(result).to.equal(providerA);

      const resultB = registry.getProvider("google");
      expect(resultB).to.equal(providerB);
    });

    it("should throw if provider not found", () => {
      expect(() => registry.getProvider("unknown")).to.throw("No embedding provider found for identifier: unknown");
    });
  });

  describe("getProviderForModel", () => {
    it("should return provider for model with prefix", () => {
      const result = registry.getProviderForModel("openai/embedding-ada-002");
      expect(result).to.equal(providerA);

      const resultB = registry.getProviderForModel("google/text-embedding");
      expect(resultB).to.equal(providerB);
    });

    it("should throw if provider for model prefix not found", () => {
      expect(() => registry.getProviderForModel("unknown/model")).to.throw("No embedding provider found for identifier: unknown");
    });
  });

  describe("getDefaultProvider", () => {
    it("should return the default provider", () => {
      const result = registry.getDefaultProvider();
      expect(result).to.equal(providerA);
    });
  });

  describe("getAllModels", () => {
    it("keeps the available embedding catalog when another provider fails", () => {
      providerA.getEmbeddingModels.throws(new Error("offline"));
      expect(registry.getAllModels()).to.deep.equal(providerB.getEmbeddingModels());
    });

    it("should return all models from all providers", () => {
      const models = registry.getAllModels();
      expect(models).to.have.lengthOf(2);
      expect(models[0].provider).to.equal("openai");
      expect(models[1].provider).to.equal("google");
    });
  });
});
