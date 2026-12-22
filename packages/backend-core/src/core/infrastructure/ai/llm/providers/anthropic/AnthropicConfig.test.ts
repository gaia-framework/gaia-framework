import { expect } from "chai";
import { anthropicModelInfo } from "./AnthropicConfig.js";

describe("anthropicModelInfo", () => {
  it("declares the verified Sonnet 4.6 input and output limits", () => {
    const model = anthropicModelInfo.find(item => item.providerModel === "claude-sonnet-4-6");

    expect(model?.maxContextLength).to.equal(1_000_000);
    expect(model?.maxOutputTokens).to.equal(128_000);
  });

  for (const model of [
    'claude-opus-5-6', 'claude-sonnet-5-6',
    'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1',
  ]) {
    it(`advertises the supported ${model} catalog contract`, () => {
      const info = anthropicModelInfo.find(entry => entry.id === `anthropic/${model}`);

      expect(info).to.include({
        providerModel: model,
        supportsTools: true,
        supportsInstructions: true,
        supportsReasoning: true,
        maxContextLength: 1_000_000,
        maxOutputTokens: 128_000,
      });
      expect(info?.inputModalities).to.deep.equal(['text', 'image']);
      expect(info?.outputModalities).to.deep.equal(['text']);
      expect(info?.defaultSettings?.temperature).to.equal(undefined);
    });
  }

  it("advertises only models that are not scheduled to retire in 2026", () => {
    expect(anthropicModelInfo.map(model => model.providerModel)).to.deep.equal([
      'claude-fable-5-2',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
      'claude-haiku-4-5-20251001',
      'claude-haiku-4-5',
      'claude-opus-4-8',
      'claude-opus-4-7',
      'claude-opus-4-6',
      'claude-sonnet-4-6',
      'claude-sonnet-5',
      'claude-opus-5',
      'claude-fable-5',
    ]);
    expect(anthropicModelInfo.every(model => model.supportsInstructions)).to.equal(true);
  });

  it("declares each model's supported effort range so clients never offer an invalid level", () => {
    const allEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    const withoutXHigh = ['low', 'medium', 'high', 'max'];
    const effortsFor = (id: string) => anthropicModelInfo.find(model => model.providerModel === id)?.supportedReasoningEfforts;

    for (const id of [
      'claude-opus-5-6', 'claude-sonnet-5-6',
      'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7',
      'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5',
    ]) expect(effortsFor(id), id).to.deep.equal(allEfforts);

    for (const id of ['claude-opus-4-6', 'claude-sonnet-4-6']) expect(effortsFor(id), id).to.deep.equal(withoutXHigh);

    for (const id of ['claude-haiku-4-5', 'claude-haiku-4-5-20251001']) expect(effortsFor(id), id).to.be.undefined;
  });

  it("declares complete limits and modalities for the added and corrected models", () => {
    for (const id of ['claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6']) {
      const model = anthropicModelInfo.find(item => item.providerModel === id);

      expect(model, id).to.include({ supportsReasoning: true, maxContextLength: 1_000_000, maxOutputTokens: 128_000 });
      expect(model?.inputModalities, id).to.deep.equal(['text', 'image']);
    }

    expect(anthropicModelInfo.find(item => item.providerModel === 'claude-haiku-4-5-20251001')?.maxOutputTokens).to.equal(64_000);
  });

  it("declares current Claude 5 limits without incompatible sampling defaults", () => {
    const claudeFiveIds = new Set([
      "claude-sonnet-5",
      "claude-opus-5",
      "claude-fable-5",
    ]);
    const claudeFiveModels = anthropicModelInfo.filter(model =>
      claudeFiveIds.has(model.providerModel)
    );

    expect(claudeFiveModels.map(model => model.providerModel)).to.deep.equal([
      "claude-sonnet-5",
      "claude-opus-5",
      "claude-fable-5",
    ]);
    for (const model of claudeFiveModels) {
      expect(model.maxContextLength).to.equal(1_000_000);
      expect(model.maxOutputTokens).to.equal(128_000);
      expect(model.supportsTools).to.equal(true);
      expect(model.defaultSettings).to.be.undefined;
    }
  });
});
