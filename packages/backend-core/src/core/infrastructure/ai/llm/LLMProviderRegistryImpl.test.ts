import { expect } from "chai";
import sinon from "sinon";
import { LLMProviderRegistryImpl } from "./LLMProviderRegistryImpl.js";
import { LLMProvider } from "../../../domain/ports/ai/llm/LLMProvider.js";
import { OpenAILLMProvider } from "./providers/openai/OpenAILLMProvider.js";
import { AzureLLMProvider } from "./providers/azure/AzureLLMProvider.js";

describe("LLMProviderRegistryImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let providerA: sinon.SinonStubbedInstance<LLMProvider>;
  let providerB: sinon.SinonStubbedInstance<LLMProvider>;
  let getAllProvidersStub: sinon.SinonStub;
  let registry: LLMProviderRegistryImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();

    providerA = sandbox.createStubInstance(OpenAILLMProvider);
    (providerA as any).id = "openai";
    providerA.isValidModel.resolves(true);

    providerB = sandbox.createStubInstance(AzureLLMProvider);
    (providerB as any).id = "azure";
    providerB.isValidModel.resolves(false);

    getAllProvidersStub = sandbox.stub().returns([providerA, providerB]);
    registry = new LLMProviderRegistryImpl(getAllProvidersStub);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("getProvider", () => {
    it("should return the correct provider by identifier", () => {
      const result = registry.getProvider("openai");
      expect(result).to.equal(providerA);

      const resultB = registry.getProvider("azure");
      expect(resultB).to.equal(providerB);
    });

    it("should throw if provider not found", () => {
      expect(() => registry.getProvider("unknown")).to.throw("No LLM provider found for identifier: unknown");
    });

    it("should cache the provider map after first call", () => {
      registry.getProvider("openai");
      registry.getProvider("azure");
      expect(getAllProvidersStub.calledOnce).to.equal(true);
    });
  });

  describe("getLlmProviderForModel", () => {
    it("should return provider if model is valid", async () => {
      providerA.isValidModel.resolves(true);
      const result = await registry.getLlmProviderForModel("openai/modelX");
      expect(result).to.equal(providerA);
      expect(providerA.isValidModel.calledWith("openai/modelX")).to.equal(true);
    });

    for (const identifier of ["unknown", "github"]) {
      it(`rejects an unavailable ${identifier} model without substituting an active provider`, async () => {
        await expect(registry.getLlmProviderForModel(`${identifier}/modelX`))
          .to.be.rejectedWith(`No LLM provider found for identifier: ${identifier}`);

        sinon.assert.notCalled(providerA.isValidModel);
        sinon.assert.notCalled(providerB.isValidModel);
        sinon.assert.notCalled(providerA.getResponse);
        sinon.assert.notCalled(providerB.getResponse);
      });
    }

    it("should throw if provider does not validate model", async () => {
      providerB.isValidModel.resolves(false);
      await expect(registry.getLlmProviderForModel("azure/modelY"))
        .to.be.rejectedWith("No valid LLM provider found for model: azure/modelY");
    });
  });
});