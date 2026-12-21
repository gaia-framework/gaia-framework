import type { ModelRequestUsage } from '../../../domain/models/runs/ModelRequestUsage.js';

type UsageRecord = Record<string, unknown>;
const record = (value: unknown): UsageRecord => value !== null && typeof value === 'object' ? value as UsageRecord : {};
const tokens = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const sum = (...values: (number | undefined)[]): number | undefined => {
  if (values.some(value => value === undefined)) return undefined;

  return tokens(values.reduce<number>((total, value) => total + value!, 0));
};

export function responseUsage(value: unknown): ModelRequestUsage {
  const usage = record(value);

  return {
    inputTokens: tokens(usage.input_tokens),
    outputTokens: tokens(usage.output_tokens),
    cachedInputTokens: tokens(record(usage.input_tokens_details).cached_tokens),
    reasoningOutputTokens: tokens(record(usage.output_tokens_details).reasoning_tokens),
  };
}

export function chatCompletionUsage(value: unknown): ModelRequestUsage {
  const usage = record(value);

  const input = tokens(usage.prompt_tokens);
  const completion = tokens(usage.completion_tokens);
  const reasoning = tokens(record(usage.completion_tokens_details).reasoning_tokens);
  const total = tokens(usage.total_tokens);
  // Foundry Grok reports visible and reasoning tokens separately. Only combine
  // them when the provider's total confirms that completion excludes reasoning.
  const separateReasoning = total !== undefined && total === sum(input, completion, reasoning);

  return {
    inputTokens: input,
    outputTokens: separateReasoning ? sum(completion, reasoning) : completion,
    cachedInputTokens: tokens(record(usage.prompt_tokens_details).cached_tokens),
    reasoningOutputTokens: reasoning,
  };
}

export function anthropicUsage(value: unknown): ModelRequestUsage {
  const usage = record(value);
  const outputTokens = tokens(usage.output_tokens);
  const thinking = tokens(record(usage.output_tokens_details).thinking_tokens);
  // Anthropic input_tokens excludes cache reads and writes. Optional cache fields
  // are absent on providers without caching; a missing primary total is unknown.
  return {
    inputTokens: sum(tokens(usage.input_tokens), tokens(usage.cache_read_input_tokens ?? 0), tokens(usage.cache_creation_input_tokens ?? 0)),
    outputTokens,
    cachedInputTokens: tokens(usage.cache_read_input_tokens),
    // Output already includes thinking. A contradictory breakdown must not invalidate the total.
    ...(thinking !== undefined && (outputTokens === undefined || thinking <= outputTokens) && { reasoningOutputTokens: thinking }),
  };
}

export function googleUsage(value: unknown): ModelRequestUsage {
  const usage = record(value);

  return {
    inputTokens: sum(tokens(usage.promptTokenCount), tokens(usage.toolUsePromptTokenCount ?? 0)),
    outputTokens: sum(tokens(usage.candidatesTokenCount), tokens(usage.thoughtsTokenCount ?? 0)),
    cachedInputTokens: tokens(usage.cachedContentTokenCount),
    reasoningOutputTokens: tokens(usage.thoughtsTokenCount),
  };
}

export function cohereUsage(value: unknown): ModelRequestUsage {
  const usage = record(record(record(value).usage).tokens);

  return { inputTokens: tokens(usage.inputTokens), outputTokens: tokens(usage.outputTokens) };
}

export function cloudflareUsage(value: unknown): ModelRequestUsage {
  return chatCompletionUsage(record(record(value).result).usage);
}
