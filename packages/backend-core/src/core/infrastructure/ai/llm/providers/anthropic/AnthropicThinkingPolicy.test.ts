import { expect } from "chai";
import { resolveAnthropicOutputConfig, resolveAnthropicThinkingPolicy } from "./AnthropicThinkingPolicy.js";
import { resolveClaudeContextSummaryInstructions } from "./AnthropicModelCapabilities.js";
import { CONTEXT_SUMMARY_INSTRUCTIONS, CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES } from "../../context/PortableContextAdapter.js";

describe("AnthropicThinkingPolicy", () => {
  for (const model of [
    'claude-opus-5-6', 'claude-sonnet-5-6',
    'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7',
    'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-haiku-5-5-20261021',
  ]) {
    it(`forwards every supported ${model} effort and never invents one`, () => {
      for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
        expect(resolveAnthropicOutputConfig(model, effort)).to.deep.equal({ effort });
      }

      for (const effort of ['none', 'minimal'] as const) expect(resolveAnthropicOutputConfig(model, effort)).to.be.undefined;

      expect(resolveAnthropicOutputConfig(model)).to.be.undefined;
    });
  }

  for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6']) {
    it(`omits xhigh for ${model} while forwarding its supported efforts`, () => {
      for (const effort of ['low', 'medium', 'high', 'max'] as const) {
        expect(resolveAnthropicOutputConfig(model, effort)).to.deep.equal({ effort });
      }

      expect(resolveAnthropicOutputConfig(model, 'xhigh')).to.be.undefined;
    });
  }

  it('does not apply the effort policy to older models or unrecognized versions', () => {
    for (const model of [
      'claude-haiku-5-6', 'claude-opus-5-60', 'claude-sonnet-5-6x', 'claude-opus-5-7',
      'claude-haiku-4-5-20251001', 'claude-haiku-5', 'claude-haiku-5-50', 'claude-haiku-5-5x', 'other-claude-haiku-5-5',
      'claude-opus-4-80', 'claude-opus-4-8x', 'other-claude-opus-4-8', 'claude-sonnet-5-50', 'claude-fable-5-3',
    ]) {
      expect(resolveAnthropicOutputConfig(model, 'low'), model).to.be.undefined;
    }

    expect(resolveAnthropicThinkingPolicy('claude-haiku-4-5-20251001')).to.deep.equal({
      thinking: { type: 'enabled', budget_tokens: 10_000 }, minimumMaxTokens: 10_001,
    });
  });

  it("requests visible summaries without manual budgets on current Claude models", () => {
    for (const model of [
      'claude-opus-5-6', 'claude-sonnet-5-6',
      'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-opus-4-8', 'claude-opus-4-7',
    ]) {
      expect(resolveAnthropicThinkingPolicy(model)).to.deep.equal({
        thinking: { type: 'adaptive', display: 'summarized' },
        minimumMaxTokens: 1,
      });
    }
  });

  it("uses Claude 5 default adaptive thinking without manual parameters", () => {
    for (const model of ["claude-sonnet-5", "claude-opus-5", "claude-fable-5"]) {
      expect(resolveAnthropicThinkingPolicy(model)).to.deep.equal({
        minimumMaxTokens: 1,
      });
    }
  });

  it("limits the shortened summary instructions to Claude Opus 5", () => {
    expect(resolveClaudeContextSummaryInstructions("claude-opus-5")).to.equal(CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES);

    for (const model of ["claude-fable-5-2", "claude-opus-5-5", "claude-fable-5-1", "claude-sonnet-5", "claude-opus-4-8", "claude-haiku-4-5", "claude-opus-5-50"]) {
      expect(resolveClaudeContextSummaryInstructions(model), model).to.equal(CONTEXT_SUMMARY_INSTRUCTIONS);
    }

    expect(CONTEXT_SUMMARY_INSTRUCTIONS).to.include("Apply JSON escaping only");
    expect(CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES).not.to.include("Apply JSON escaping only");
    expect(CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES).to.include("Return only a JSON object");
  });

  it("uses adaptive thinking for Claude 4.6", () => {
    expect(resolveAnthropicThinkingPolicy("claude-sonnet-4-6")).to.deep.equal({
      thinking: { type: "adaptive" },
      minimumMaxTokens: 1,
    });
  });

  it("retains bounded manual thinking for Claude 4.5", () => {
    expect(resolveAnthropicThinkingPolicy("claude-opus-4-5")).to.deep.equal({
      thinking: { type: "enabled", budget_tokens: 10_000 },
      minimumMaxTokens: 10_001,
    });
  });

  it("does not send unsupported thinking parameters to older models", () => {
    expect(resolveAnthropicThinkingPolicy("claude-3-5-sonnet-20241022")).to.deep.equal({
      minimumMaxTokens: 1,
    });
  });
});
