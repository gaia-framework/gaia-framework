import { resolveOpenAIResponseSettings } from "../openai/responses/OpenAIResponseSettingsPolicy.js";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import {
  getAzureModelInfo,
  azureOpenAIBaseUrl,
  azureModelTemplates,
  resolveAzureConnection,
  resolveAzureModelApi,
  resolveAzureModelBaseModel,
} from "./AzureConfig.js";

describe("AzureConfig", () => {
  let configService: ConfigService;

  beforeEach(() => {
    configService = {
      getOptional: sinon.stub(),
      getString: sinon.stub(),
    } as unknown as ConfigService;
  });

  for (const template of Object.values(azureModelTemplates).filter(entry => entry.baseModel.startsWith('claude-'))) {
    it(`preserves system instructions for the ${template.key} Foundry template`, () => {
      (configService.getOptional as sinon.SinonStub).returns({
        'team-claude': { template: template.key, deploymentName: 'custom-claude' },
      });

      const [model] = getAzureModelInfo(configService);

      expect(model.supportsInstructions).to.equal(true);
      expect(model.providerModel).to.equal('custom-claude');
      expect(resolveAzureModelApi(model)).to.equal('messages');

      expect(model).to.include({
        supportsReasoning: true,
        maxContextLength: 1_000_000,
        maxOutputTokens: 128_000,
      });
      expect(model.inputModalities).to.deep.equal(['text', 'image']);
      expect(model.supportedReasoningEfforts).to.deep.equal(
        ['claude-opus-4-6', 'claude-sonnet-4-6'].includes(template.key)
          ? ['low', 'medium', 'high', 'max']
          : ['low', 'medium', 'high', 'xhigh', 'max'],
      );
    });
  }

  it("publishes no template for a model retired or retiring on Foundry in 2026", () => {
    for (const retired of ['claude-opus-4-1', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5', 'gpt-5.2-chat']) {
      expect(Object.keys(azureModelTemplates)).not.to.include(retired);
    }
  });

  it("should return model info using template when template exists", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "gpt-4o": {
        deploymentName: "my-gpt4o-deployment",
        displayName: "Custom GPT-4o",
        enabled: true,
      },
    });

    const modelInfo = getAzureModelInfo(configService);

    expect(modelInfo).to.be.an("array").with.lengthOf(1);
    expect(modelInfo[0]).to.include({
      id: "azure/gpt-4o",
      providerModel: "my-gpt4o-deployment",
      displayName: "Custom GPT-4o",
      provider: "Azure",
      type: "llm",
    });
    expect(modelInfo[0].maxOutputTokens).to.equal(16_384);
    expect(modelInfo[0].defaultSettings).to.deep.include({ maxTokens: 4_096, temperature: 0.7 });
    expect(modelInfo[0].supportedApis).to.include("responses");
  });

  for (const baseModel of ["gpt-5.6-luna", "gpt-6-luna", "gpt-6-sol"]) {
    it("retains " + baseModel + " image, tool and reasoning capabilities without imposing new defaults", () => {
      (configService.getOptional as sinon.SinonStub).returns({ "team-luna": { template: baseModel, deploymentName: "custom-deployment" } });
      const [model] = getAzureModelInfo(configService);

      expect(model).to.include({
        id: "azure/team-luna",
        providerModel: "custom-deployment",
        baseModel,
        supportsTools: true,
        supportsStructuredOutputs: true,
        maxContextLength: 1_050_000,
        maxOutputTokens: 128_000
      });
      expect(model.inputModalities).to.deep.equal(["text", "image"]);
      expect(model.supportedReasoningEfforts).to.deep.equal(["none", "low", "medium", "high", "xhigh", "max"]);
      expect(model.defaultSettings).to.be.undefined;
      if (baseModel.startsWith('gpt-6-')) {
        expect(resolveOpenAIResponseSettings(model, { reasoningEffort: 'none', temperature: 0 }))
          .to.deep.equal({ reasoning: { summary: 'detailed', effort: 'none' }, temperature: 0 });
        expect(resolveOpenAIResponseSettings(model, { reasoningEffort: 'low', temperature: 0 }))
          .not.to.have.property('temperature');
      }
      expect(resolveAzureModelApi(model)).to.equal("responses");
      expect(resolveAzureModelBaseModel(configService, "azure/team-luna")).to.equal(baseModel);
    });

  }

  it("includes Foundry output limits for GPT, Phi and Grok deployments", () => {
    const templates = [
      'gpt-5.1', 'gpt-5.1-codex', 'gpt-5.1-codex-max', 'gpt-5.2', 'gpt-5.4', 'gpt-5.4-pro',
      'Phi-4-mini-reasoning', 'grok-4-1-fast-reasoning',
    ];

    for (const template of templates) {
      expect(azureModelTemplates[template].maxOutputTokens, template).to.equal(128_000);
    }
  });

  it("uses Foundry windows while preserving deployment-specific limits", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "gpt-4o": {}, "gpt-5.1-codex-max": {}, "gpt-5.4": {},
      "private": { template: "gpt-5.4", maxContextLength: 65_536 },
    });
    const windows = Object.fromEntries(getAzureModelInfo(configService).map(model => [model.id, model.maxContextLength]));

    expect(windows).to.deep.equal({
      "azure/gpt-4o": 128_000, "azure/gpt-5.1-codex-max": 400_000,
      "azure/gpt-5.4": 1_050_000, "azure/private": 65_536,
    });
  });

  it("includes the Azure GPT-5.5 context and output limits", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "gpt-5.5": {
        deploymentName: "gpt-5.5-production",
      },
    });

    const modelInfo = getAzureModelInfo(configService);

    expect(modelInfo).to.have.lengthOf(1);
    expect(modelInfo[0]).to.include({
      id: "azure/gpt-5.5",
      providerModel: "gpt-5.5-production",
      maxContextLength: 1_050_000,
      maxOutputTokens: 128_000,
    });
  });

  it("keeps the Azure Astra 6.3 limits when an alias requests a larger window or response", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "team-astra": {
        template: "gpt-6.3-astra",
        maxContextLength: 2_000_000,
        maxOutputTokens: 256_000,
      },
    });

    const [model] = getAzureModelInfo(configService);

    expect(model).to.include({
      maxContextLength: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
    });
  });

  for (const baseModel of ["gpt-6.3-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"]) {
    it(`preserves configured overrides for shared ${baseModel} template metadata`, () => {
      (configService.getOptional as sinon.SinonStub).returns({
        "team-model": {
          template: baseModel,
          deploymentName: "configured-deployment",
          displayName: "Team chat",
          supportsTools: false,
          maxContextLength: 10_000,
          maxOutputTokens: 2_000,
          defaultSettings: { maxTokens: 512 },
        },
      });

      const [model] = getAzureModelInfo(configService);

      expect(model).to.include({
        baseModel,
        providerModel: "configured-deployment",
        displayName: "Team chat",
        supportsTools: false,
        maxContextLength: 10_000,
        maxOutputTokens: 2_000,
      });
      expect(model.defaultSettings).to.deep.equal({ maxTokens: 512 });
      expect(model.inputModalities).to.deep.equal(["text", "image"]);
      expect(resolveAzureModelApi(model)).to.equal("responses");
    });
  }

  for (const [modelKey, template] of [
    ["gpt-6.1-sol", "gpt-6.1-sol"],
    ["team-sol", "gpt-6.1-sol"],
    ["team-astra-62", "gpt-6.2-astra"],
    ["team-sol-62", "gpt-6.2-sol"],
    ["gpt-6.3-astra", "gpt-6.3-astra"],
    ["team-astra-63", "gpt-6.3-astra"],
  ]) {
    it(`resolves ${template} capabilities independently of deployment name ${modelKey}`, () => {
      (configService.getOptional as sinon.SinonStub).returns({
        [modelKey]: {
          ...(modelKey === template ? {} : { template }),
          deploymentName: "production-sol",
        },
        disabled: { template, enabled: false },
      });

      const models = getAzureModelInfo(configService);
      const [model] = models;

      expect(models).to.have.lengthOf(1);
      expect(model).to.include({
        id: `azure/${modelKey}`,
        providerModel: "production-sol",
        baseModel: template,
        supportsTools: true,
        supportsInstructions: true,
        supportsReasoning: true,
        supportsStructuredOutputs: true,
        maxContextLength: 1_050_000,
        maxOutputTokens: 128_000,
        samplingParameters: "never",
      });
      expect(model.maxInputTokens).to.equal(template === "gpt-6.3-astra" ? 922_000 : undefined);
      expect(model.supportedApis).to.deep.equal(["responses"]);
      expect(model.supportedReasoningEfforts).to.deep.equal(["low", "medium", "high", "xhigh", "max"]);
      expect(model.inputModalities).to.deep.equal(["text", "image"]);
      expect(model.outputModalities).to.deep.equal(["text"]);
      expect(model.defaultSettings).to.be.undefined;
      expect(resolveAzureModelApi(model)).to.equal("responses");
      expect(resolveAzureModelBaseModel(configService, `azure/${modelKey}`)).to.equal(template);
      expect(resolveOpenAIResponseSettings(model, { reasoningEffort: "high", temperature: 0 }))
        .to.deep.equal({ reasoning: { summary: "detailed", effort: "high" } });
      expect(() => resolveOpenAIResponseSettings(model, { reasoningEffort: "none" }))
        .to.throw("none");
      expect(() => resolveOpenAIResponseSettings(model, { reasoningEffort: "minimal" }))
        .to.throw("minimal");
    });
  }

  for (const modelKey of ["gpt-6-astra", "team-astra"]) {
    it(`retains Astra capabilities for configured deployment ${modelKey}`, () => {
      (configService.getOptional as sinon.SinonStub).returns({
        [modelKey]: { template: "gpt-6-astra", deploymentName: "production-chat" },
        disabled: { template: "gpt-6-astra", enabled: false },
      });
      const models = getAzureModelInfo(configService);

      expect(models).to.have.lengthOf(1);
      expect(models[0]).to.include({
        id: `azure/${modelKey}`,
        providerModel: "production-chat",
        baseModel: "gpt-6-astra",
        supportsTools: true,
        supportsInstructions: true,
        supportsReasoning: true,
        supportsStructuredOutputs: true,
        maxContextLength: 1_050_000,
        maxOutputTokens: 128_000,
      });
      expect(models[0].supportedReasoningEfforts).to.deep.equal(["low", "medium", "high", "xhigh", "max"]);
      expect(models[0].inputModalities).to.deep.equal(["text", "image"]);
      expect(models[0].outputModalities).to.deep.equal(["text"]);
      expect(models[0].supportedApis).to.deep.equal(["responses"]);
      expect(resolveAzureModelApi(models[0])).to.equal("responses");
    });
  }

  it("resolves the default Claude 5.6 deployment names alongside existing Claude deployments", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "claude-opus-5-6": {},
      "claude-sonnet-5-6": {},
      "claude-opus-5-5": {},
      "claude-sonnet-5-5": { enabled: false },
    });

    const models = getAzureModelInfo(configService);

    expect(models.map(model => model.id)).to.have.members([
      "azure/claude-opus-5-6",
      "azure/claude-sonnet-5-6",
      "azure/claude-opus-5-5",
    ]);

    for (const model of models) {
      expect(model.id).to.equal(`azure/${model.providerModel}`);
      expect(model.baseModel).to.equal(model.providerModel);
      expect(model.supportedApis).to.deep.equal(["messages"]);
      expect(model.supportsTools).to.equal(true);
      expect(model.outputModalities).to.deep.equal(["text"]);
      expect(model.defaultSettings).to.be.undefined;
    }
  });

  it("exposes a Claude 5 template only through an actual configured deployment", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "claude-sonnet-5": {
        deploymentName: "team-claude-sonnet-5",
      },
    });

    const modelInfo = getAzureModelInfo(configService);

    expect(modelInfo).to.have.lengthOf(1);
    expect(modelInfo[0]).to.include({
      id: "azure/claude-sonnet-5",
      providerModel: "team-claude-sonnet-5",
      maxContextLength: 1_000_000,
      maxOutputTokens: 128_000,
      supportsTools: true,
    });
    expect(modelInfo[0].supportedApis).to.deep.equal(["messages"]);
    expect(modelInfo[0].defaultSettings).to.be.undefined;
  });

  it("resolves thinking policy from the template instead of a custom deployment name", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "team-sonnet": {
        template: "claude-sonnet-4-6",
        deploymentName: "production-chat-model",
      },
    });

    expect(resolveAzureModelBaseModel(configService, "azure/team-sonnet"))
      .to.equal("claude-sonnet-4-6");
  });

  it("should return model info using only deployment config when no template exists", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "custom-model": {
        deploymentName: "custom-deployment",
        displayName: "Custom Model",
        supportsTools: false,
        supportedApis: ["chat_completions"],
        maxContextLength: 100000,
        maxOutputTokens: 4096,
        defaultSettings: {
          maxTokens: 2048,
          temperature: 0.5,
        },
        enabled: true,
      },
    });

    const modelInfo = getAzureModelInfo(configService);

    expect(modelInfo).to.be.an("array").with.lengthOf(1);
    expect(modelInfo[0]).to.include({
      id: "azure/custom-model",
      providerModel: "custom-deployment",
      displayName: "Custom Model",
      provider: "Azure",
      type: "llm",
      supportsTools: false,
      maxContextLength: 100000,
      maxOutputTokens: 4096,
    });
    expect(modelInfo[0].defaultSettings).to.deep.include({ maxTokens: 2048, temperature: 0.5 });
    expect(modelInfo[0].supportedApis).to.include("chat_completions");
  });

  it("requires explicit context metadata for custom Azure deployments", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "custom-model": {
        deploymentName: "custom-deployment",
        supportedApis: ["responses"],
      },
    });

    expect(() => getAzureModelInfo(configService)).to.throw(
      'Azure deployment "custom-model" has no built-in template; configure maxContextLength explicitly.',
    );
  });

  it("uses only the enabled registration when a disabled deployment has the same normalized key", () => {
    const getOptional = configService.getOptional as sinon.SinonStub;
    const active = { endpoint: "https://active.example.test", apiKey: "active-key" };
    getOptional.withArgs("ai.llm.providers.azure.connections").returns({
      retired: { endpoint: "https://retired.example.test", apiKey: "retired-key" },
      active,
    });
    getOptional.withArgs("ai.llm.providers.azure.deployments").returns({
      chat: { enabled: false, connection: "retired", template: "gpt-4o" },
      "azure/chat": { connection: "active", template: "gpt-6.2-sol" },
    });

    expect(getAzureModelInfo(configService).map(model => model.id)).to.deep.equal(["azure/chat"]);
    expect(resolveAzureModelBaseModel(configService, "azure/chat")).to.equal("gpt-6.2-sol");
    expect(resolveAzureConnection(configService, "azure/chat")).to.deep.equal(active);
  });

  it("should throw if duplicate model keys are defined", () => {
    (configService.getOptional as sinon.SinonStub).returns({
      "gpt-4o": {},
      "azure/gpt-4o": {},
    });

    expect(() => getAzureModelInfo(configService)).to.throw(
      'Duplicate Azure deployment key "gpt-4o". Do not define both "gpt-4o" and "azure/gpt-4o".'
    );
  });

  it('should throw if endpoint is missing for azureOpenAIBaseUrl', () => {
    expect(() => azureOpenAIBaseUrl('')).to.throw('Missing Azure Foundry endpoint');
  });

  it("should return an empty array when azure deployments are not configured", () => {
    (configService.getOptional as sinon.SinonStub).returns(undefined);

    const modelInfo = getAzureModelInfo(configService);

    expect(modelInfo).to.deep.equal([]);
  });

  it('should return correct base URL for azureOpenAIBaseUrl', () => {
    const url = azureOpenAIBaseUrl("https://example.com/");

    expect(url).to.equal("https://example.com/openai/v1/");
  });

  it('preserves the configured project path while trimming whitespace and trailing slashes', () => {
    const url = azureOpenAIBaseUrl('  https://example.com/api/projects/east///  ');

    expect(url).to.equal('https://example.com/api/projects/east/openai/v1/');
  });

  it("infers a deployment API when exactly one is supported", () => {
    expect(resolveAzureModelApi({
      id: "azure/custom",
      providerModel: "custom",
      displayName: "Custom",
      provider: "Azure",
      type: "llm",
      supportedApis: ["chat_completions"],
    })).to.equal("chat_completions");
  });

  it("uses an explicit compatible API for a multi-API deployment", () => {
    expect(resolveAzureModelApi({
      id: "azure/custom",
      providerModel: "custom",
      displayName: "Custom",
      provider: "Azure",
      type: "llm",
      supportedApis: ["responses", "chat_completions"],
      api: "chat_completions",
    })).to.equal("chat_completions");
  });

  it("rejects an explicit API that the deployment does not support", () => {
    expect(() => resolveAzureModelApi({
      id: "azure/custom",
      providerModel: "custom",
      displayName: "Custom",
      provider: "Azure",
      type: "llm",
      supportedApis: ["responses"],
      api: "chat_completions",
    })).to.throw("selects API chat_completions");
  });

  it("preserves Responses-first compatibility for an implicit multi-API deployment", () => {
    expect(resolveAzureModelApi({
      id: "azure/custom",
      providerModel: "custom",
      displayName: "Custom",
      provider: "Azure",
      type: "llm",
      supportedApis: ["chat_completions", "responses"],
    })).to.equal("responses");
  });
});
