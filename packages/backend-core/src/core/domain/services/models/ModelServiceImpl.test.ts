import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import ModelServiceImpl from "./ModelServiceImpl.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { LLMProvider } from "../../ports/ai/llm/LLMProvider.js";
import { LLMInfo } from "../../models/llms/LLMInfo.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { OpenAILLMProvider } from "../../../infrastructure/ai/llm/providers/openai/OpenAILLMProvider.js";
import { AzureLLMProvider } from "../../../infrastructure/ai/llm/providers/azure/AzureLLMProvider.js";
import { ConfigService } from "@gaia-framework/config";
import { getGoogleModelProfile } from "../../../infrastructure/ai/llm/providers/google/GoogleConfig.js";
import { OllamaCloudService } from "../../../infrastructure/ai/llm/providers/ollama/OllamaCloudService.js";
import { OllamaCloudLLMProvider } from "../../../infrastructure/ai/llm/providers/ollama/OllamaLLMProvider.js";
import { LocalLLMChatProviderService } from "../../../infrastructure/ai/llm/providers/local/LocalLLMChatProviderService.js";
import { ToolProcessor } from "../../../infrastructure/ai/tools/processing/ToolProcessor.js";
import { MessageContextService } from "../chat/MessageContextService.js";

describe("ModelServiceImpl", () => {
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let providerMock1: sinon.SinonStubbedInstance<LLMProvider>;
  let providerMock2: sinon.SinonStubbedInstance<LLMProvider>;
  let configMock: sinon.SinonStubbedInstance<ConfigService>;
  let modelService: ModelServiceImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);
    providerMock1 = sandbox.createStubInstance<LLMProvider>(OpenAILLMProvider);
    providerMock2 = sandbox.createStubInstance<LLMProvider>(AzureLLMProvider);
    configMock = sandbox.createStubInstance(ConfigService);
    configMock.getString.withArgs('defaultModel').returns("openai/gpt-5.6-terra");

    modelService = new ModelServiceImpl([providerMock1, providerMock2], loggerMock, configMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  const setProviderId = (provider: sinon.SinonStubbedInstance<LLMProvider>, id: string) => {
    Object.defineProperty(provider, "id", {
      value: id,
      configurable: true,
    });
  };

  it('uses the selected-provider cache for tool capabilities without rediscovering unrelated models', async () => {
    setProviderId(providerMock1, 'openai');
    const model: LLMInfo = {
      id: 'openai/plain',
      providerModel: 'plain',
      displayName: 'Plain',
      provider: 'openai',
      type: 'llm',
      supportsTools: false
    };
    providerMock1.getModels.resolves([model]);

    expect(await modelService.getModelInfo(model.id)).to.equal(model);
    expect(await modelService.getModelInfo(model.id)).to.equal(model);
    expect(await modelService.getModelInfo('openai/unknown')).to.be.undefined;

    sinon.assert.calledOnce(providerMock1.getModels);
    sinon.assert.notCalled(providerMock2.getModels);
  });

  describe("getModels", () => {
    it("shares concurrent cold and expired refreshes without changing the catalog", async () => {
      const clock = sandbox.useFakeTimers({ toFake: ["Date"] });
      const first: LLMInfo[] = [
        {
          id: "model1",
          providerModel: "model1",
          provider: "prov1",
          displayName: "Model",
          type: "llm",
          maxContextLength: 8192
        }
      ];
      let finish!: (models: LLMInfo[]) => void;
      providerMock1.getModels.callsFake(() => new Promise(resolve => {
        finish = resolve;
      }));
      providerMock2.getModels.resolves([]);
      const pending = Array.from({ length: 12 }, () => modelService.getModels());

      sinon.assert.calledOnce(providerMock1.getModels);
      sinon.assert.calledOnce(providerMock2.getModels);

      finish(first);

      const results = await Promise.all(pending);

      expect(results.every(result => result === results[0])).to.equal(true);
      expect(results[0]).to.deep.equal(first);

      clock.tick(300_001);
      const expired = [modelService.getModels(), modelService.getModels()];

      expect(providerMock1.getModels.callCount).to.equal(2);

      const revised = [{ ...first[0], maxContextLength: 16384 }];
      finish(revised);

      expect(await Promise.all(expired)).to.deep.equal([revised, revised]);
      expect(await modelService.getMaxTokensForModel("model1", 100)).to.equal(16284);
    });

    it("does not retain a failed refresh or share between service instances", async () => {
      providerMock1.getModels.rejects(new Error("provider unavailable"));
      providerMock2.getModels.resolves([]);
      const failure = new Error("logger failure");
      loggerMock.warn.throws(failure);

      const outcomes = await Promise.allSettled([modelService.getModels(), modelService.getModels()]);

      expect(outcomes.every(result => result.status === "rejected" && result.reason === failure)).to.equal(true);

      loggerMock.warn.resetBehavior();
      providerMock1.getModels.resolves([]);

      expect(await modelService.getModels()).to.deep.equal([]);

      expect(providerMock1.getModels.callCount).to.equal(2);

      const other = new ModelServiceImpl([providerMock1, providerMock2], loggerMock, configMock);

      await other.getModels();

      expect(providerMock1.getModels.callCount).to.equal(3);
    });

    it("should get all models from all providers", async () => {
      const models1: LLMInfo[] = [
        {
          id: "model1",
          providerModel: "pm1",
          displayName: "Model 1",
          provider: "prov1",
          type: "llm",
          maxContextLength: 8192
        }
      ];
      const models2: LLMInfo[] = [
        {
          id: "model2",
          providerModel: "pm2",
          displayName: "Model 2",
          provider: "prov2",
          type: "llm",
          maxContextLength: 4096
        }
      ];
      providerMock1.getModels.resolves(models1);
      providerMock2.getModels.resolves(models2);

      const result = await modelService.getModels();

      expect(result).to.deep.equal([...models1, ...models2]);
    });

    it("keeps healthy provider models when another catalog fails", async () => {
      const healthyModels: LLMInfo[] = [
        {
          id: "openai/gpt-5.6-terra",
          providerModel: "gpt-5.6-terra",
          displayName: "GPT-5.6 Terra",
          provider: "openai",
          type: "llm",
        }
      ];
      setProviderId(providerMock1, "openai");
      setProviderId(providerMock2, "lmstudio");
      providerMock1.getModels.resolves(healthyModels);
      providerMock2.getModels.rejects(new Error("private provider response"));

      expect(await modelService.getModels()).to.deep.equal(healthyModels);

      sinon.assert.calledWith(
        loggerMock.warn,
        "Model catalog provider is unavailable",
        { provider: "lmstudio" },
      );
    });

    it("includes recovered providers immediately after a partial catalog", async () => {
      providerMock1.getModels.resolves([]);
      providerMock2.getModels.onFirstCall().rejects(new Error("offline"));
      providerMock2.getModels.onSecondCall().resolves([{
        id: "azure/restored", providerModel: "deployment", displayName: "Restored", provider: "azure", type: "llm",
      }]);
      expect(await modelService.getModels()).to.deep.equal([]);
      expect((await modelService.getModels()).map(model => model.id)).to.deep.equal(["azure/restored"]);
    });

    it("reuses the cached model catalog within the ttl", async () => {
      const models1: LLMInfo[] = [
        {
          id: "model1",
          providerModel: "pm1",
          displayName: "Model 1",
          provider: "prov1",
          type: "llm",
          maxContextLength: 8192,
        },
      ];
      providerMock1.getModels.resolves(models1);
      providerMock2.getModels.resolves([]);

      const first = await modelService.getModels();
      const second = await modelService.getModels();

      expect(first).to.deep.equal(models1);
      expect(second).to.deep.equal(models1);
      sinon.assert.calledOnce(providerMock1.getModels);
      sinon.assert.calledOnce(providerMock2.getModels);
    });
  });

  describe("selected provider catalogs", () => {
    it("does not wait for unrelated providers and expires selected metadata", async () => {
      const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
      setProviderId(providerMock1, 'openai');
      setProviderId(providerMock2, 'azure');
      providerMock1.getModels.callsFake(() => new Promise(() => {}));
      const model: LLMInfo = {
        id: 'azure/gpt-6-luna', providerModel: 'deployment',
        provider: 'Azure', displayName: 'Luna', type: 'llm', maxContextLength: 1050000
      };
      providerMock2.getModels.resolves([model]);

      expect(await modelService.isValidModel(model.id)).to.equal(true);
      expect(await modelService.getMaxTokensForModel(model.id, 100)).to.equal(1049900);

      sinon.assert.calledOnce(providerMock2.getModels);
      sinon.assert.notCalled(providerMock1.getModels);
      clock.tick(300001);
      providerMock2.getModels.resolves([]);

      expect(await modelService.isValidModel(model.id)).to.equal(false);

      let unavailable = false;

      try { await modelService.getMaxTokensForModel(model.id, 100); } catch { unavailable = true; }

      expect(unavailable).to.equal(true);
    });

    it("shares a selected-provider refresh and fails closed without another provider fallback", async () => {
      setProviderId(providerMock2, 'azure');
      let finish!: (models: LLMInfo[]) => void;
      providerMock2.getModels.callsFake(() => new Promise(resolve => { finish = resolve; }));
      const pending = [modelService.isValidModel('azure/gpt-6-luna'), modelService.isValidModel('azure/gpt-6-luna')];

      sinon.assert.calledOnce(providerMock2.getModels);
      finish([]);

      expect(await Promise.all(pending)).to.deep.equal([false, false]);

      sinon.assert.notCalled(providerMock1.getModels);
    });

    it("does not retain a failed selected-provider refresh", async () => {
      setProviderId(providerMock2, 'azure');
      providerMock2.getModels.rejects(new Error('private catalog response'));

      expect(await modelService.isValidModel('azure/gpt-6-luna')).to.equal(false);

      providerMock2.getModels.resolves([{
        id: 'azure/gpt-6-luna', providerModel: 'deployment',
        provider: 'Azure', displayName: 'Luna', type: 'llm'
      }]);

      expect(await modelService.isValidModel('azure/gpt-6-luna')).to.equal(true);

      expect(JSON.stringify(loggerMock.warn.args)).not.to.include('private catalog response');
      sinon.assert.notCalled(providerMock1.getModels);
    });
  });

  describe("isValidModel", () => {
    it("should validate model existence", async () => {
      const models: LLMInfo[] = [
        {
          id: "modelA",
          providerModel: "pmA",
          displayName: "Model A",
          provider: "provA",
          type: "llm"
        }
      ];
      providerMock1.getModels.resolves(models);
      providerMock2.getModels.resolves([]);

      expect(await modelService.isValidModel("modelA")).to.equal(true);
      expect(await modelService.isValidModel("modelB")).to.equal(false);
    });
  });

  describe("resolveModel", () => {
    it("does not redirect former OpenAI chat selections before or after catalog discovery", async () => {
      setProviderId(providerMock1, "openai");
      sandbox.stub(modelService, "getDefaultModel").returns("azure/other");
      providerMock1.isValidModel.resolves(false);
      providerMock1.getModels.resolves([]);
      providerMock2.getModels.resolves([]);

      const checkSelections = async () => {
        for (const model of [
          "openai/gpt-4o-audio-preview", "openai/gpt-4o-mini-audio-preview",
          "openai/gpt-4o-transcribe", "openai/gpt-4o-mini-transcribe",
        ]) {
          await rejects(modelService.resolveModel(model), { code: "run_model_unavailable" });
        }
        expect(await modelService.resolveModel("openai/another-model")).to.equal("azure/other");
      };

      await checkSelections();
      await modelService.getModels();
      await checkSelections();
    });

    it("checks a retired default only when needed and honors a registered custom route", async () => {
      const retired = "openai/gpt-4o-transcribe";
      setProviderId(providerMock1, "openai");
      sandbox.stub(modelService, "getDefaultModel").returns(retired);
      providerMock1.isValidModel.resolves(false);
      providerMock1.isValidModel.withArgs("openai/available").resolves(true);

      await rejects(modelService.resolveModel(), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("openai/missing"), { code: "run_model_unavailable" });
      expect(await modelService.resolveModel("openai/available")).to.equal("openai/available");

      providerMock1.isValidModel.withArgs(retired).resolves(true);
      expect(await modelService.resolveModel(retired)).to.equal(retired);
      expect(await modelService.resolveModel()).to.equal(retired);
    });

    it("rejects unavailable MiniMax models and keeps unavailable local selections off MiniMax", async () => {
      setProviderId(providerMock1, "minimax");
      sandbox.stub(modelService, "getDefaultModel").returns("minimax/MiniMax-M4");
      providerMock1.isValidModel.resolves(false);
      await rejects(modelService.resolveModel("minimax/MiniMax-M2"), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("lmstudio/offline"), { code: "run_model_unavailable" });
    });

    it("keeps an unavailable Alibaba selection on its workspace and a local selection off Alibaba", async () => {
      setProviderId(providerMock1, "alibaba");
      sandbox.stub(modelService, "getDefaultModel").returns("alibaba/qwen4-max");
      providerMock1.isValidModel.resolves(false);

      await rejects(modelService.resolveModel("alibaba/unavailable"), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("lmstudio/offline"), { code: "run_model_unavailable" });
    });

    it("keeps an unavailable OpenCode or local selection from switching providers", async () => {
      setProviderId(providerMock1, "opencode");
      sandbox.stub(modelService, "getDefaultModel").returns("opencode/deepseek/shared");
      providerMock1.isValidModel.resolves(false);
      await rejects(modelService.resolveModel("opencode/deepseek/removed"), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("lmstudio/offline"), { code: "run_model_unavailable" });
    });

    it("keeps disabled Z.ai requests from falling back to another provider", async () => {
      sandbox.stub(modelService, "getDefaultModel").returns("openai/other");
      providerMock1.isValidModel.resolves(false);
      await rejects(modelService.resolveModel("zai/glm-5.4"), { code: "run_model_unavailable" });
    });

    it("keeps a missing Requesty route from falling back to the default provider", async () => {
      setProviderId(providerMock1, "requesty");
      sandbox.stub(modelService, "getDefaultModel").returns("openai/other");
      providerMock1.isValidModel.resolves(false);

      await rejects(modelService.resolveModel("requesty/azure/model@eu"), { code: "run_model_unavailable" });
    });

    it("rejects unavailable Silk Compute models without falling back", async () => {
      setProviderId(providerMock1, "silkcompute");
      providerMock1.isValidModel.resolves(false);
      await rejects(modelService.resolveModel("silkcompute/retired"), { code: "run_model_unavailable" });
    });

    it("keeps an unavailable Abliteration route from falling back to another provider", async () => {
      setProviderId(providerMock1, "abliteration");
      providerMock1.isValidModel.resolves(false);

      await rejects(modelService.resolveModel("abliteration/abliterated-model"), { code: "run_model_unavailable" });
    });

    it("preserves explicit regional Bedrock routes when discovery cannot resolve a model", async () => {
      setProviderId(providerMock1, "amazon");
      sandbox.stub(modelService, "getDefaultModel").returns("openai/other");
      providerMock1.isValidModel.resolves(false);

      await rejects(modelService.resolveModel("amazon/us.unavailable"), { code: "run_model_unavailable" });
    });

    it("keeps an unavailable Ollama selection from executing on the other provider", async () => {
      setProviderId(providerMock1, "ollama");
      setProviderId(providerMock2, "ollama-cloud");
      sandbox.stub(modelService, "getDefaultModel").returns("ollama-cloud/shared");
      providerMock1.isValidModel.resolves(false);
      await rejects(modelService.resolveModel("ollama/shared"), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("lmstudio/offline"), { code: "run_model_unavailable" });
      await rejects(modelService.resolveModel("foundry-local/offline"), { code: "run_model_unavailable" });
      sinon.assert.notCalled(providerMock2.isValidModel);
      sinon.assert.notCalled(providerMock2.getModels);

      providerMock1.getModels.resolves([]);
      providerMock2.getModels.resolves([{
        id: "ollama-cloud/shared", provider: "ollama-cloud", providerModel: "shared", displayName: "shared", type: "llm",
      }]);
      await modelService.getModels();
      await rejects(modelService.resolveModel("ollama/shared"), { code: "run_model_unavailable" });
      expect(await modelService.resolveModel("ollama-cloud/shared")).to.equal("ollama-cloud/shared");
    });

    it("should validate a provided model against the targeted provider when the catalog cache is cold", async () => {
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");
      setProviderId(providerMock1, "openai");
      setProviderId(providerMock2, "azure");
      providerMock1.isValidModel.resolves(true);

      const result = await modelService.resolveModel("openai/gpt-5.5");

      expect(result).to.equal("openai/gpt-5.5");
      sinon.assert.calledOnceWithExactly(providerMock1.isValidModel, "openai/gpt-5.5");
      sinon.assert.notCalled(providerMock2.isValidModel);
      sinon.assert.notCalled(providerMock1.getModels);
      sinon.assert.notCalled(providerMock2.getModels);
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using provided model/));
    });

    it("should resolve to default model when the targeted provider rejects a cold-cache explicit model", async () => {
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");
      setProviderId(providerMock1, "openai");
      setProviderId(providerMock2, "azure");
      providerMock1.isValidModel.resolves(false);

      const result = await modelService.resolveModel("openai/not-a-real-model");

      expect(result).to.equal("default-llm-model");
      sinon.assert.calledOnceWithExactly(providerMock1.isValidModel, "openai/not-a-real-model");
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using default model/));
    });

    it("should resolve to default model when no provider matches a cold-cache explicit model", async () => {
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");
      setProviderId(providerMock1, "openai");
      setProviderId(providerMock2, "azure");

      const result = await modelService.resolveModel("unknown-provider/model-x");

      expect(result).to.equal("default-llm-model");
      sinon.assert.notCalled(providerMock1.isValidModel);
      sinon.assert.notCalled(providerMock2.isValidModel);
      sinon.assert.notCalled(providerMock1.getModels);
      sinon.assert.notCalled(providerMock2.getModels);
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using default model/));
    });

    it("should validate an unqualified cold-cache model against the catalog before defaulting", async () => {
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");
      setProviderId(providerMock1, "openai");
      setProviderId(providerMock2, "azure");
      providerMock1.getModels.resolves([
        {
          id: "gpt-4o",
          providerModel: "gpt-4o",
          displayName: "GPT-4o",
          provider: "openai",
          type: "llm",
        },
      ]);
      providerMock2.getModels.resolves([]);

      const result = await modelService.resolveModel("gpt-4o");

      expect(result).to.equal("gpt-4o");
      sinon.assert.notCalled(providerMock1.isValidModel);
      sinon.assert.notCalled(providerMock2.isValidModel);
      sinon.assert.calledOnce(providerMock1.getModels);
      sinon.assert.calledOnce(providerMock2.getModels);
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using provided model/));
    });

    it("should resolve to provided valid model", async () => {
      const models: LLMInfo[] = [
        {
          id: "modelX",
          providerModel: "pmX",
          displayName: "Model X",
          provider: "provX",
          type: "llm"
        }
      ];
      providerMock1.getModels.resolves(models);
      providerMock2.getModels.resolves([]);
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");

      await modelService.getModels();

      const result = await modelService.resolveModel("modelX");

      expect(result).to.equal("modelX");
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using provided model/));
    });

    it("should resolve to default model if provided model is invalid", async () => {
      providerMock1.getModels.resolves([]);
      providerMock2.getModels.resolves([]);
      sandbox.stub(modelService, "getDefaultModel").returns("default-llm-model");

      await modelService.getModels();

      const result = await modelService.resolveModel("invalid-model");

      expect(result).to.equal("default-llm-model");
      sinon.assert.calledWith(loggerMock.info, sinon.match(/Using default model/));
    });
  });

  describe("getMaxTokensForModel", () => {
    it("admits the first long cloud message using selected metadata after a tags-only catalog read", async () => {
      const prefix = "ai.llm.providers.ollama-cloud";
      configMock.getBoolean.withArgs(prefix + ".enabled").returns(true);
      configMock.getOptionalString.withArgs(prefix + ".apiKey").returns("test-key");
      configMock.getNumber.withArgs(prefix + ".requestTimeoutMs").returns(2000);
      configMock.getNumber.withArgs(prefix + ".defaultContextLength").returns(32_768);
      const fetch = sandbox.stub(globalThis, "fetch").callsFake(async (url, init) => {
        if (String(url) === "https://ollama.com/api/tags") {
          return Response.json({ models: [{ name: "large", digest: "digest", capabilities: ["completion", "thinking"] }] });
        }
        expect(String(url)).to.equal("https://ollama.com/api/show");
        expect(JSON.parse(String(init?.body))).to.deep.equal({ model: "large" });
        return Response.json({ model_info: { "model.context_length": 131_072 }, thinking: { values: ["high"] } });
      });
      const cloud = new OllamaCloudService(loggerMock, configMock, sandbox.createStubInstance(ToolProcessor));
      const provider = new OllamaCloudLLMProvider(cloud, sandbox.createStubInstance(LocalLLMChatProviderService), configMock);
      const models = new ModelServiceImpl([provider], loggerMock, configMock);
      const [listed] = await models.getModels();
      expect(listed.maxContextLength).to.equal(32_768);
      expect(await models.getModelInfo("ollama-cloud/unlisted")).to.be.undefined;
      sinon.assert.calledOnce(fetch);

      const context = new MessageContextService(loggerMock, models, { countInputTokens: () => 0 });
      const text = " hello".repeat(40_000);
      const history = await context.trimToContextLimit("user", [{ role: "user", content: [{ type: "text", text }] }], "", listed.id);
      expect(history[0].content).to.deep.equal([{ type: "text", text }]);
      expect(await models.getMaxTokensForModel(listed.id, 2048)).to.equal(129_024);
      expect((await models.getModelInfo(listed.id))?.supportedReasoningEfforts).to.deep.equal(["high"]);
      sinon.assert.calledTwice(fetch);
    });

    it("reserves Carbon's default and requested output within its unified context", async () => {
      const profile = getGoogleModelProfile("google/gemini-4-carbon")!;
      setProviderId(providerMock1, "google");
      providerMock1.getModels.resolves([profile.info]);
      providerMock2.getModels.resolves([]);

      expect(await modelService.getMaxTokensForModel(profile.info.id, undefined, undefined, {})).to.equal(983_040);
      expect(await modelService.getMaxTokensForModel(profile.info.id, 65_536)).to.equal(983_040);
    });

    it("should get max tokens for a valid model", async () => {
      const models: LLMInfo[] = [
        {
          id: "modelY",
          providerModel: "pmY",
          displayName: "Model Y",
          provider: "provY",
          type: "llm",
          maxContextLength: 10000
        }
      ];
      providerMock1.getModels.resolves(models);
      providerMock2.getModels.resolves([]);

      const result = await modelService.getMaxTokensForModel("modelY");

      expect(result).to.equal(7_500);
    });

    it("only uses a provider estimate absent a configured or advertised window", async () => {
      setProviderId(providerMock1, "fixture");
      const model = { id: "fixture/example", type: "llm" as const, displayName: "Example", providerModel: "example", provider: "fixture" };
      providerMock1.getModels.resolves([model, { ...model, id: "fixture/small", maxContextLength: 8192 }]);
      const estimate = sandbox.stub<[string], number | undefined>().returns(128_000);
      providerMock1.estimateContextWindow = estimate;

      expect(await modelService.getMaxTokensForModel(model.id, 4096)).to.equal(123_904);
      expect(await modelService.getMaxTokensForModel(model.id, 4096, 64_000)).to.equal(59_904);
      expect(await modelService.getMaxTokensForModel("fixture/small", 1024)).to.equal(7168);
      sinon.assert.calledOnceWithExactly(estimate, model.id);
      estimate.returns(Infinity);
      expect(await modelService.getMaxTokensForModel(model.id, 4096)).to.equal(28_672);
    });

    it("uses a warned 32K fallback when catalog context metadata is missing", async () => {
      providerMock1.getModels.resolves([
        {
          id: "legacy/unknown-model",
          providerModel: "unknown-model",
          displayName: "Unknown Model",
          provider: "legacy",
          type: "llm",
        }
      ]);
      providerMock2.getModels.resolves([]);

      expect(await modelService.getMaxTokensForModel("legacy/unknown-model")).to.equal(24_576);
      expect(await modelService.getMaxTokensForModel("legacy/unknown-model")).to.equal(24_576);

      sinon.assert.calledOnceWithExactly(
        loggerMock.warn,
        "Model catalog entry is missing context metadata; using conservative fallback",
        {
          model: "legacy/unknown-model",
          provider: "legacy",
          fallbackContextLength: 32_768,
        },
      );
    });

    it("honors a separate input ceiling without enlarging a smaller configured window", async () => {
      setProviderId(providerMock1, "fixture");
      const model = {
        id: "fixture/capped",
        providerModel: "capped",
        displayName: "Capped",
        provider: "fixture",
        type: "llm" as const,
        maxContextLength: 1_050_000,
        maxInputTokens: 922_000,
        maxOutputTokens: 128_000,
      };

      providerMock1.getModels.resolves([model]);

      expect(await modelService.getMaxTokensForModel(model.id)).to.equal(922_000);
      expect(await modelService.getMaxTokensForModel(model.id, 4096, undefined, { maxTokens: 4096 })).to.equal(922_000);
      expect(await modelService.getMaxTokensForModel(model.id, 4096, 64_000)).to.equal(59_904);
    });

    it("reserves the same output as accounted execution before fitting automatic history", async () => {
      setProviderId(providerMock1, "fixture");
      const model = {
        id: "fixture/pro", providerModel: "pro", displayName: "Pro", provider: "fixture", type: "llm" as const,
        maxContextLength: 400_000, maxOutputTokens: 272_000,
      };
      providerMock1.getModels.resolves([
        model, { ...model, id: "fixture/full", maxOutputTokens: 400_000 },
        { ...model, id: "fixture/default", defaultSettings: { maxTokens: 2_000 } },
      ]);
      const automatic = (id: string, maxTokens?: number) =>
        modelService.getMaxTokensForModel(id, maxTokens, undefined, { maxTokens });
      expect(await automatic(model.id)).to.equal(128_000);
      expect(await automatic(model.id, 64)).to.equal(399_936);
      expect(await automatic("fixture/default")).to.equal(398_000);
      expect(await automatic("fixture/full")).to.equal(391_808);
      expect(await modelService.getMaxTokensForModel(model.id)).to.equal(128_000);
      type Resolver = NonNullable<LLMProvider["resolveRequestSettings"]>;
      providerMock1.resolveRequestSettings = sandbox.stub<Parameters<Resolver>, ReturnType<Resolver>>()
        .returns({ maxTokens: 100_000 });
      expect(await automatic(model.id)).to.equal(300_000);
    });

    it("uses the configured fallback without replacing a known limit or a caller's override", async () => {
      const model: LLMInfo = {
        id: "fixture/text", providerModel: "text", displayName: "Text", provider: "fixture", type: "llm",
      };

      setProviderId(providerMock1, "fixture");
      configMock.getOptionalNumber.withArgs("ai.llm.options.fallbackOutputTokens").returns(6_000);
      providerMock1.getModels.resolves([
        model,
        { ...model, id: "fixture/known", maxOutputTokens: 16_000 },
        { ...model, id: "fixture/large", maxOutputTokens: 65_536 },
      ]);
      const service = new ModelServiceImpl([providerMock1], loggerMock, configMock);

      expect(await service.getMaxTokensForModel(model.id)).to.equal(26_768);
      expect(await service.getMaxTokensForModel(model.id, 512)).to.equal(32_256);
      expect(await service.getMaxTokensForModel("fixture/known")).to.equal(16_768);
      expect(await service.getMaxTokensForModel("fixture/large")).to.equal(26_768);
      expect(await service.getMaxTokensForModel("fixture/large", undefined, 8_192)).to.equal(6_144);
      expect(await service.getMaxTokensForModel("fixture/large", undefined, 131_072)).to.equal(65_536);
    });

    it("uses local token estimates for missing windows and respects a configured window", async () => {
      const model = {
        id: "fixture/text", providerModel: "text", displayName: "Text", provider: "fixture", type: "llm" as const,
      };
      providerMock1.getModels.resolves([model, { ...model, id: "fixture/small", maxContextLength: 8192 }]);
      providerMock2.getModels.resolves([]);
      const history = Array.from({ length: 36 }, (_, index) => ({
        role: "user" as const,
        content: [{ type: "text" as const, text: index + " token".repeat(1000) }],
      }));
      const service = new MessageContextService(loggerMock, modelService, { countInputTokens: () => 0 });
      const estimate = (contextWindowTokens?: number) => service.trimToContextLimit(
        "owner", history, "", model.id, { preserveProjection: true, contextWindowTokens },
      );

      const bounded = await estimate();
      // Reserve space for the serialized messages, framing margin, and output.
      expect(bounded).to.deep.equal(history.slice(-21));
      expect(await estimate(65_536)).to.equal(history);
      expect(await estimate(16_384)).to.deep.equal(history.slice(-7));
      // Shrink an implicit allowance to fit the operator window, never a requested limit.
      expect(await estimate(8192)).to.deep.equal(history.slice(-5));
      await rejects(modelService.getMaxTokensForModel(model.id, 8192, 8192, {}), /output tokens exceed or match/);
      const small = await service.trimToContextLimit("owner", history, "", model.id, {
        preserveProjection: true, contextWindowTokens: 8192, settings: { maxTokens: 2048 },
      });
      expect(small).to.deep.equal(history.slice(-5));
      expect(await modelService.getMaxTokensForModel("fixture/small", 1024, 65_536)).to.equal(7168);
    });

    it("should throw error if model not found in getMaxTokensForModel", async () => {
      providerMock1.getModels.resolves([]);
      providerMock2.getModels.resolves([]);

      await rejects(modelService.getMaxTokensForModel("missing-model"), {
        message: "Model missing-model not found",
      });
    });

    it("should throw error if configured output tokens exceed context window", async () => {
      const models: LLMInfo[] = [
        {
          id: "modelZ",
          providerModel: "pmZ",
          displayName: "Model Z",
          provider: "provZ",
          type: "llm",
          maxContextLength: 4096,
          defaultSettings: { maxTokens: 4096 },
        }
      ];
      providerMock1.getModels.resolves(models);
      providerMock2.getModels.resolves([]);

      expect(await modelService.getMaxTokensForModel("modelZ")).to.equal(3072);
      await rejects(modelService.getMaxTokensForModel("modelZ", 4096), {
        message: "Configured output tokens exceed or match total context window.",
      });
    });

    it("reserves the model default output budget for a 4K local context", async () => {
      providerMock1.getModels.resolves([
        {
          id: "ollama/gemma4:12b",
          providerModel: "gemma4:12b",
          displayName: "gemma4:12b",
          provider: "ollama",
          type: "llm",
          maxContextLength: 4096,
          defaultSettings: { maxTokens: 2048 },
        }
      ]);
      providerMock2.getModels.resolves([]);

      expect(
        await modelService.getMaxTokensForModel("ollama/gemma4:12b"),
      ).to.equal(2048);
    });

    it("reserves the request-specific output budget when provided", async () => {
      providerMock1.getModels.resolves([
        {
          id: "lmstudio/local-model",
          providerModel: "local-model",
          displayName: "Local model",
          provider: "lmstudio",
          type: "llm",
          maxContextLength: 8192,
          defaultSettings: { maxTokens: 4096 },
        }
      ]);
      providerMock2.getModels.resolves([]);

      expect(
        await modelService.getMaxTokensForModel("lmstudio/local-model", 1024),
      ).to.equal(7168);
    });
  });

  describe("getDefaultModel", () => {
    it("should return default model", () => {
      expect(modelService.getDefaultModel()).to.equal("openai/gpt-5.6-terra");
    });
  });
});
