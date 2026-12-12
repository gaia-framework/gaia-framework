import { expect } from "chai";
import { openaiModelInfo } from "./OpenAIConfig.js";

describe("OpenAIConfig", () => {
  it("enables audio and video only for the verified Astra Responses model", () => {
    const astra = openaiModelInfo.find(model => model.id === "openai/gpt-6.3-astra");

    expect(astra?.inputModalities).to.deep.equal(["text", "image", "audio", "video"]);
    expect(astra?.supportsAgenticVideo).to.equal(true);
    expect(astra?.inputLimits).to.deep.equal({
      maxAttachments: 20,
      maxImages: 1500,
      maxInlineBytes: 24 * 1024 * 1024,
      maxAudioDurationSeconds: 1200,
      maxDecodedAudioBytes: 64 * 1024 * 1024,
    });
    expect(openaiModelInfo.filter(model => model.inputModalities?.includes("video"))).to.deep.equal([astra]);
  });

  it("declares GPT-6.1 Sol without duplicating the existing Luna entry", () => {
    const ids = openaiModelInfo.map(model => model.id);
    const sol = openaiModelInfo.find(model => model.id === "openai/gpt-6.1-sol");

    expect(new Set(ids).size).to.equal(ids.length);
    expect(ids.filter(id => id === "openai/gpt-6-luna")).to.have.lengthOf(1);
    expect(sol).to.include({
      providerModel: "gpt-6.1-sol",
      displayName: "GPT-6.1 Sol (OpenAI)",
      api: "responses",
      supportsTools: true,
      supportsInstructions: true,
      supportsReasoning: true,
      supportsStructuredOutputs: true,
      maxContextLength: 1_050_000,
      maxOutputTokens: 128_000,
      samplingParameters: "never",
    });
    expect(sol?.inputModalities).to.deep.equal(["text", "image"]);
    expect(sol?.outputModalities).to.deep.equal(["text"]);
    expect(sol?.supportedReasoningEfforts).to.deep.equal(["low", "medium", "high", "xhigh", "max"]);
    expect(sol?.defaultSettings).to.be.undefined;
  });

  it("adds Terra on Responses without changing existing model defaults", () => {
    const terra = openaiModelInfo.find(model => model.id === "openai/gpt-6.1-terra");

    expect(terra).to.include({
      providerModel: "gpt-6.1-terra",
      displayName: "GPT-6.1 Terra (OpenAI)",
      api: "responses",
      supportsTools: true,
      supportsInstructions: true,
      supportsReasoning: true,
      supportsStructuredOutputs: true,
      maxContextLength: 1_050_000,
      maxOutputTokens: 128_000,
      samplingParameters: "without_reasoning",
    });
    expect(terra?.inputModalities).to.deep.equal(["text", "image"]);
    expect(terra?.outputModalities).to.deep.equal(["text"]);
    expect(terra?.supportedReasoningEfforts).to.deep.equal([
      "none", "low", "medium", "high", "xhigh", "max",
    ]);
    expect(terra?.defaultSettings).to.be.undefined;
  });

  for (const [modelName, displayName] of [["gpt-6.2-astra", "Astra"], ["gpt-6.2-sol", "Sol"]]) {
    it(`publishes ${modelName} as a reasoning-only Responses model`, () => {
      const model = openaiModelInfo.find(entry => entry.id === `openai/${modelName}`);

      expect(model).to.include({
        providerModel: modelName,
        displayName: `GPT-6.2 ${displayName} (OpenAI)`,
        api: "responses",
        supportsTools: true,
        supportsInstructions: true,
        supportsReasoning: true,
        supportsStructuredOutputs: true,
        maxContextLength: 1_050_000,
        maxOutputTokens: 128_000,
        samplingParameters: "never",
      });
      expect(model?.inputModalities).to.deep.equal(["text", "image"]);
      expect(model?.outputModalities).to.deep.equal(["text"]);
      expect(model?.supportedReasoningEfforts).to.deep.equal(["low", "medium", "high", "xhigh", "max"]);
    });
  }

  it("retains every pre-Astra model identity and API route", () => {
    // Independent pre-migration fixture, grouped by route to avoid repeating
    // the same provider prefix and API name for each model.
    const baselineByRoute = {
      chat_completions: [
        "gpt-4o-audio-preview", "gpt-4o-mini-audio-preview",
        "gpt-4o-mini-transcribe", "gpt-4o-transcribe",
      ],
      responses: [
        "gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-chat-latest",
        "gpt-5-pro-2025-10-06", "gpt-5-pro",
        "gpt-5.1", "gpt-5.1-2025-11-13", "gpt-5.1-codex", "gpt-5.1-codex-max",
        "gpt-5.2", "gpt-5.2-2025-12-11", "gpt-5.2-pro", "gpt-5.2-pro-2025-12-11",
        "gpt-5.2-codex", "gpt-5.3-codex", "gpt-5.4", "gpt-5.4-2026-03-05",
        "gpt-5.4-nano", "gpt-5.4-mini", "gpt-5.5", "gpt-5.5-pro",
        "gpt-5.6", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
      ],
    };
    let baselineCount = 0;
    for (const [api, providerModels] of Object.entries(baselineByRoute)) {
      for (const providerModel of providerModels) {
        const id = `openai/${providerModel}`;
        expect(openaiModelInfo.find(model => model.id === id)).to.include({ id, providerModel, api });
        baselineCount++;
      }
    }
    expect(baselineCount).to.equal(30);
    expect(openaiModelInfo).to.have.length(baselineCount + 8);
  });

  it("keeps GPT-6 modality arrays independently owned by each catalog entry", () => {
    const sol = openaiModelInfo.find(model => model.id === "openai/gpt-6.1-sol");
    const luna = openaiModelInfo.find(model => model.id === "openai/gpt-6-luna");

    expect(sol?.inputModalities).to.deep.equal(luna?.inputModalities);
    expect(sol?.inputModalities).not.to.equal(luna?.inputModalities);
    expect(sol?.outputModalities).to.deep.equal(luna?.outputModalities);
    expect(sol?.outputModalities).not.to.equal(luna?.outputModalities);
  });

  it("advertises the GPT-5.6 family with official context limits", () => {
    const expectedModels = [
      ["openai/gpt-5.6", "gpt-5.6"],
      ["openai/gpt-5.6-sol", "gpt-5.6-sol"],
      ["openai/gpt-5.6-terra", "gpt-5.6-terra"],
      ["openai/gpt-5.6-luna", "gpt-5.6-luna"],
    ];

    for (const [id, providerModel] of expectedModels) {
      const model = openaiModelInfo.find(candidate => candidate.id === id);
      expect(model).to.include({
        id,
        providerModel,
        supportsTools: true,
        supportsReasoning: true,
        maxContextLength: 1_050_000,
        maxOutputTokens: 128_000,
        api: "responses",
        supportsStructuredOutputs: true,
      });
      expect(model?.inputModalities).to.deep.equal(["text", "image"]);
      expect(model?.outputModalities).to.deep.equal(["text"]);
    }
  });

  for (const name of ['sol', 'luna']) {
    it('declares GPT-6 ' + name + ' limits and reasoning without changing defaults', () => {
      const model = openaiModelInfo.find(item => item.id === 'openai/gpt-6-' + name);
      expect(model).to.include({ providerModel: 'gpt-6-' + name, api: 'responses',
        maxContextLength: 1_050_000, maxOutputTokens: 128_000, supportsTools: true,
        supportsInstructions: true, supportsStructuredOutputs: true });
      expect(model?.supportedReasoningEfforts).to.deep.equal(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
      expect(model?.samplingParameters).to.equal('without_reasoning');
      expect(model?.inputModalities).to.deep.equal(['text', 'image']);
      expect(model?.defaultSettings).to.be.undefined;
    });
  }

  it("declares the implemented API for every OpenAI model", () => {
    expect(openaiModelInfo.length).to.be.greaterThan(0);
    for (const model of openaiModelInfo) {
      expect(model.api, model.id).to.be.oneOf(["responses", "chat_completions"]);
    }
  });

  it("advertises GPT-5 and Astra chat models while retaining audio and transcription models", () => {
    const apiFor = (id: string) => openaiModelInfo.find(model => model.id === id)?.api;
    const retainedLegacyMedia = new Set([
      "openai/gpt-4o-audio-preview",
      "openai/gpt-4o-mini-audio-preview",
      "openai/gpt-4o-mini-transcribe",
      "openai/gpt-4o-transcribe",
    ]);

    expect(apiFor("openai/gpt-5.5")).to.equal("responses");
    expect(apiFor("openai/gpt-5.6")).to.equal("responses");
    expect(apiFor("openai/gpt-5.6-terra")).to.equal("responses");
    expect(apiFor("openai/gpt-4o-audio-preview")).to.equal("chat_completions");
    const gpt6Models = new Set([
      "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "openai/gpt-6.2-astra", "openai/gpt-6-astra",
      "openai/gpt-6.1-sol", "openai/gpt-6.1-terra", "openai/gpt-6-sol", "openai/gpt-6-luna",
    ]);
    expect(openaiModelInfo.every(model =>
      model.id.startsWith("openai/gpt-5") || gpt6Models.has(model.id) || retainedLegacyMedia.has(model.id)
    )).to.equal(true);
    expect(apiFor("openai/gpt-4o")).to.be.undefined;
    expect(apiFor("openai/o3")).to.be.undefined;
  });
});
