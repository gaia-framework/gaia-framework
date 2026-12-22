import "reflect-metadata";
import assert from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { LLMProvider } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import ModelServiceImpl from "../../../../../domain/services/models/ModelServiceImpl.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { OpenCodeCatalog } from "./OpenCodeCatalog.js";

const base = {
  type: "chat", id: "example-v2", canonical_id: "vendor/model-v2", name: "Model 2",
  limit: { context: 100_000, input: 80_000, output: 15_000 },
  cost: { text: { input: { price: 1 }, output: { price: 3 } } },
  modalities: { input: ["text", "image/png", "application/pdf"], output: ["text"] },
  capabilities: {
    tools: { supported: true }, reasoning: { supported: true, effort: ["low", "high", "future-effort"] },
    temperature: false, top_p: true, structured_output: true,
  },
  api: { "chat-completions": { compatibility: { reasoning_field: "reasoning_content", max_tokens_field: "max_tokens" } } },
};

describe("OpenCodeCatalog", () => {
  afterEach(() => sinon.restore());

  function setup(enabled = true, key = "test-key") {
    const config = sinon.createStubInstance(ConfigService);
    config.getBoolean.withArgs("ai.llm.providers.opencode.enabled").returns(enabled);
    config.getOptionalString.withArgs("ai.llm.providers.opencode.apiKey").returns(key);
    config.getNumber.withArgs("ai.llm.providers.opencode.requestTimeoutMs").returns(3000);
    return { catalog: new OpenCodeCatalog(config), config };
  }

  it("returns only workspace-eligible paid text chats and keeps gateway route aliases distinct", async () => {
    const { catalog, config } = setup();
    const fetch = sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
      assert.equal(String(url), "https://opencode.ai/inference/v1/models");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-key");
      return Response.json({ data: [base, { ...base, id: "alternate" }, { ...base, id: "vendor/path" },
        { ...base, id: "anonymous", canonical_id: null }, { ...base, type: "decision", id: "decision" },
        { ...base, id: "free-stealth", cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
        { ...base, id: "trial-free" }, { ...base, id: "no-price", cost: {} }, { id: "bare" },
        { ...base, id: "image-only", modalities: { input: ["image/png"], output: ["text"] } }] });
    });
    const [models, same] = await Promise.all([catalog.getModels(), catalog.getModels()]);
    assert.deepEqual(models.map(model => model.id), ["opencode/vendor/example-v2", "opencode/vendor/alternate", "opencode/vendor/vendor/path", "opencode/anonymous"]);
    assert.deepEqual(same, models);
    assert.equal(models[0].providerModel, "example-v2");
    assert.deepEqual(models[0].inputModalities, ["text", "image"]);
    assert.deepEqual(models[0].supportedReasoningEfforts, ["low", "high"]);
    assert.equal(models[0].supportsTools, true);
    assert.equal("inference" in models[0], false);
    assert.deepEqual(catalog.getCachedModelInfo(models[0].id)?.inference, {
      temperature: false, topP: true, structuredOutput: true, imageMimeTypes: ["image/png"],
      reasoningField: "reasoning_content", maxTokensField: "max_tokens",
    });
    assert.equal(await catalog.getModelInfo("opencode/vendor/model-v2"), undefined);
    // GAIA must honor both the input limit and the reserved output budget.
    const provider: LLMProvider = { id: "opencode", getModels: () => catalog.getModels(),
      isValidModel: async id => !!await catalog.getModelInfo(id), getResponse: sinon.stub() };
    const logger: LoggerService = sinon.createStubInstance(WinstonLoggerService);
    const service = new ModelServiceImpl([provider], logger, config);
    assert.equal(await service.getMaxTokensForModel(models[0].id, 4000), 76_000);
    assert.equal(await service.getMaxTokensForModel(models[0].id, undefined, undefined, {}), 65_000);
    sinon.assert.calledOnce(fetch);
  });

  it("keeps saved IDs bound to the same raw route across catalog additions and removals", async () => {
    const clock = sinon.useFakeTimers({ toFake: ["Date"] });
    const { catalog } = setup();
    const short = { ...base, id: "alias" };
    const qualified = { ...base, id: "vendor/alias" };
    const shortId = "opencode/vendor/alias";
    const qualifiedId = "opencode/vendor/vendor/alias";
    let data = [short];
    sinon.stub(globalThis, "fetch").callsFake(async () => Response.json({ data }));
    assert.equal((await catalog.getModelInfo(shortId))?.providerModel, short.id);

    data = [qualified, short];
    clock.tick(60_001);
    assert.deepEqual((await catalog.getModels()).map(model => [model.id, model.providerModel]), [
      [qualifiedId, qualified.id], [shortId, short.id],
    ]);

    data = [qualified];
    clock.tick(60_001);
    assert.equal(await catalog.getModelInfo(shortId), undefined);
    assert.equal((await catalog.getModelInfo(qualifiedId))?.providerModel, qualified.id);

    data = [short];
    clock.tick(60_001);
    assert.equal(await catalog.getModelInfo(qualifiedId), undefined);
    assert.equal((await catalog.getModelInfo(shortId))?.providerModel, short.id);
  });

  it("uses only valid canonical vendors and preserves every raw route segment", async () => {
    const { catalog } = setup();
    sinon.stub(globalThis, "fetch").resolves(Response.json({ data: [
      { ...base, id: "upstream/family/model", canonical_id: "catalog-vendor/model" },
      { ...base, id: "upstream/model", canonical_id: null },
      { ...base, id: "upstream/alternate", canonical_id: "../model" },
      { ...base, id: "short", canonical_id: "vendor//model" },
      { ...base, id: "another", canonical_id: "unqualified" },
    ] }));
    assert.deepEqual((await catalog.getModels()).map(model => model.id), [
      "opencode/catalog-vendor/upstream/family/model",
      "opencode/upstream/upstream/model",
      "opencode/upstream/upstream/alternate",
      "opencode/short",
      "opencode/another",
    ]);
  });

  it("stays offline when disabled or keyless, and rejects unrelated provider IDs locally", async () => {
    const fetch = sinon.stub(globalThis, "fetch");
    assert.deepEqual(await setup(false).catalog.getModels(), []);
    assert.deepEqual(await setup(true, " ").catalog.getModels(), []);
    assert.equal(await setup().catalog.getModelInfo("openai/example-v2"), undefined);
    sinon.assert.notCalled(fetch);
  });

  it("expires private availability, retries discovery failures, and excludes upstream body text from errors", async () => {
    const clock = sinon.useFakeTimers({ toFake: ["Date"] });
    const { catalog } = setup();
    const fetch = sinon.stub(globalThis, "fetch");
    fetch.onFirstCall().resolves(Response.json({ data: [base] }));
    fetch.onSecondCall().resolves(new Response("sensitive upstream message", { status: 403 }));
    fetch.onThirdCall().resolves(Response.json({ data: [] }));
    const [first] = await catalog.getModels();
    clock.tick(60_001);
    assert.equal(catalog.getCachedModelInfo(first.id), undefined);
    await assert.rejects(catalog.getModels(), { code: "provider_access_denied", retryable: false });
    assert.equal(await catalog.getModelInfo(first.id), undefined);
    sinon.assert.calledThrice(fetch);
  });
});
