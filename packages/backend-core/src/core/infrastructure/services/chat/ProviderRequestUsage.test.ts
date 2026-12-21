import assert from 'node:assert/strict';
import { anthropicUsage, chatCompletionUsage, cloudflareUsage, cohereUsage, googleUsage, responseUsage } from './ProviderRequestUsage.js';

describe('provider usage normalization', () => {
  it('keeps absent and malformed totals unknown rather than charging zero', () => {
    for (const read of [responseUsage, chatCompletionUsage, anthropicUsage, googleUsage, cohereUsage, cloudflareUsage]) {
      assert.equal(read(undefined).inputTokens, undefined);
      assert.equal(read(undefined).outputTokens, undefined);
    }

    assert.equal(responseUsage({ input_tokens: -1, output_tokens: '12' }).inputTokens, undefined);
    assert.equal(responseUsage({ input_tokens: -1, output_tokens: '12' }).outputTokens, undefined);
    assert.equal(responseUsage({ input_tokens: Number.MAX_SAFE_INTEGER + 1 }).inputTokens, undefined);
  });
  it('preserves real zero usage and treats cached/reasoning counts as subsets', () => {
    assert.deepEqual(responseUsage({
      input_tokens: 10,
      output_tokens: 0,
      input_tokens_details: { cached_tokens: 8 },
      output_tokens_details: { reasoning_tokens: 0 }
    }),
      { inputTokens: 10, outputTokens: 0, cachedInputTokens: 8, reasoningOutputTokens: 0 });
    assert.deepEqual(chatCompletionUsage({ prompt_tokens: 12, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 15 } }),
      { inputTokens: 12, outputTokens: 20, cachedInputTokens: undefined, reasoningOutputTokens: 15 });
  });
  it('reconciles separately reported reasoning with the provider total without double charging', () => {
    const usage = { prompt_tokens: 3061, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 815 } };
    assert.equal(chatCompletionUsage({ ...usage, total_tokens: 3878 }).outputTokens, 817);
    assert.equal(chatCompletionUsage({ ...usage, completion_tokens: 817, total_tokens: 3878 }).outputTokens, 817);
    assert.equal(chatCompletionUsage({ ...usage, total_tokens: 9999 }).outputTokens, 2);
    assert.equal(chatCompletionUsage({ ...usage, completion_tokens: undefined }).outputTokens, undefined);
  });

  it('includes Anthropic separately counted cache reads and writes exactly once', () => {
    assert.equal(anthropicUsage({ input_tokens: 10, cache_read_input_tokens: 80, cache_creation_input_tokens: 20 }).inputTokens, 110);
    assert.equal(anthropicUsage({ cache_read_input_tokens: 80 }).inputTokens, undefined);
  });
  it('reports Anthropic thinking as a subset of output and discards contradictory breakdowns', () => {
    const usage = (thinking: number) => anthropicUsage({ output_tokens: 9, output_tokens_details: { thinking_tokens: thinking } });

    assert.equal(usage(7).outputTokens, 9);
    assert.equal(usage(7).reasoningOutputTokens, 7);
    assert.equal(usage(0).reasoningOutputTokens, 0);
    assert.equal(usage(10).reasoningOutputTokens, undefined);
    assert.equal(usage(-1).reasoningOutputTokens, undefined);
    assert.equal(anthropicUsage({ output_tokens_details: { thinking_tokens: 3 } }).outputTokens, undefined);
  });
  it('includes Google thought output alongside candidate output without duplicating cached input', () => {
    assert.deepEqual(googleUsage({
      promptTokenCount: 90,
      cachedContentTokenCount: 80,
      candidatesTokenCount: 20,
      thoughtsTokenCount: 30
    }),
      { inputTokens: 90, outputTokens: 50, cachedInputTokens: 80, reasoningOutputTokens: 30 });
  });
  it('accounts for the extra model input from Google server-side media processing', () => {
    const usage = googleUsage({ promptTokenCount: 315, toolUsePromptTokenCount: 353, candidatesTokenCount: 33,
      thoughtsTokenCount: 46, totalTokenCount: 747, cachedContentTokenCount: 400 });

    assert.equal(usage.inputTokens, 668);
    assert.equal(usage.outputTokens, 79);
    assert.equal(usage.cachedInputTokens, 400);
    assert.equal(googleUsage({ toolUsePromptTokenCount: 100 }).inputTokens, undefined);
  });
  it('reads actual Cohere tokens and Cloudflare result usage', () => {
    assert.deepEqual(cohereUsage({
      usage: {
        tokens: { inputTokens: 100, outputTokens: 30 },
        billedUnits: { inputTokens: 10, outputTokens: 3 }
      }
    }), { inputTokens: 100, outputTokens: 30 });
    assert.equal(cloudflareUsage({ result: { usage: { prompt_tokens: 15, completion_tokens: 5 } } }).inputTokens, 15);
  });
});
