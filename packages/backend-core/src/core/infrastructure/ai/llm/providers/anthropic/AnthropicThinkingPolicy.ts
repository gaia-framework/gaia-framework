import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import { type modelRequestOptions, providerOutputTokens } from "../../execution/ModelRequestPolicy.js";
import type Anthropic from "@anthropic-ai/sdk";
import { withBrowserScreenshots } from './AnthropicBrowserScreenshots.js';
import type { ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';
import {
  getAnthropicReasoningEfforts,
  isClaude56Model,
  isEffortWithoutXHighClaudeModel,
  isFullEffortClaudeModel,
  usesSummarizedClaudeThinking,
  type AnthropicReasoningEffort,
} from './AnthropicModelCapabilities.js';

const MANUAL_THINKING_BUDGET_TOKENS = 10_000;
const MINIMUM_MANUAL_THINKING_BUDGET_TOKENS = 1024;

export type ClaudeRequestOptions = ReturnType<typeof modelRequestOptions>;

/**
 * Compaction and changes to the available tools can invalidate signed thinking.
 * Keep the full history intact and let Claude handle prefix mismatches.
 * Token counting checks the same signatures as generation.
 */
export function prepareClaudeRequest<T extends Anthropic.Messages.MessageStreamParams | Anthropic.Messages.MessageCountTokensParams>(
  body: T,
  options?: ClaudeRequestOptions,
  baseModel: string = body.model,
) {
  const hasThinking = isClaude56Model(baseModel) && body.messages.some(message =>
    message.role === 'assistant' && Array.isArray(message.content)
      && message.content.some(block => block.type === 'thinking' || block.type === 'redacted_thinking'));

  const messages = withBrowserScreenshots(body.messages);
  const request = messages === body.messages ? body : { ...body, messages: [...messages] };

  if (!hasThinking) return [request, options] as const;

  const thinking = {
    ...(body.thinking?.type === 'adaptive' ? body.thinking : { type: 'adaptive' as const }),
    block_binding: { prefix_mismatch_behavior: 'drop_block' },
  } as const;

  return [
    { ...request, thinking },
    { ...options, headers: { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' } },
  ] as const;
}

/** Omitted or model-unsupported effort stays off the wire so manual-thinking models keep their existing policy. */
export function resolveAnthropicOutputConfig(
  providerModel: string,
  effort?: ReasoningEffort,
): { effort: AnthropicReasoningEffort } | undefined {
  const supportedEffort = getAnthropicReasoningEfforts(providerModel)?.find(candidate => candidate === effort);

  return supportedEffort ? { effort: supportedEffort } : undefined;
}

/** Always-on thinking shares a summary's bounded output, and live Fable summaries exhausted it at the default effort. */
export function resolveAnthropicSummaryOutputConfig(providerModel: string): { effort: AnthropicReasoningEffort } | undefined {
  return resolveAnthropicOutputConfig(providerModel, 'low');
}

export interface AnthropicThinkingPolicy {
  readonly thinking?: Anthropic.Messages.ThinkingConfigParam;
  readonly minimumMaxTokens: number;
}

export function resolveAnthropicThinkingPolicy(
  providerModel: string,
  maxTokens?: number,
): AnthropicThinkingPolicy {
  if (usesSummarizedClaudeThinking(providerModel)) {
    return {
      thinking: { type: "adaptive", display: "summarized" },
      minimumMaxTokens: 1,
    };
  }

  if (isFullEffortClaudeModel(providerModel)) {
    return { minimumMaxTokens: 1 };
  }

  if (isEffortWithoutXHighClaudeModel(providerModel)) {
    return {
      thinking: { type: "adaptive" },
      minimumMaxTokens: 1,
    };
  }

  if (supportsManualThinking(providerModel)) {
    const thinkingTokens = maxTokens === undefined
      ? MANUAL_THINKING_BUDGET_TOKENS
      : Math.max(MINIMUM_MANUAL_THINKING_BUDGET_TOKENS, Math.min(MANUAL_THINKING_BUDGET_TOKENS, maxTokens - 1));

    return {
      thinking: {
        type: "enabled",
        budget_tokens: thinkingTokens,
      },
      minimumMaxTokens: thinkingTokens + 1,
    };
  }

  return { minimumMaxTokens: 1 };
}

function supportsManualThinking(providerModel: string): boolean {
  return /^claude-(?:opus|sonnet)-4(?:$|-)/.test(providerModel)
    || /^claude-(?:opus|sonnet|haiku)-4-5(?:$|-)/.test(providerModel);
}

/** Use the same output allowance for context reservation and the Messages API on both Claude routes. */
export function resolveAnthropicRequestBudget(
  model: LLMInfo,
  requested?: number | null,
  context?: ToolExecutionContext,
  policyModel = model.providerModel,
) {
  const maxTokens = providerOutputTokens(model, requested, context);
  const { thinking, minimumMaxTokens } = resolveAnthropicThinkingPolicy(policyModel, maxTokens);

  if (!Number.isSafeInteger(maxTokens) || maxTokens < minimumMaxTokens
    || (model.maxOutputTokens !== undefined && maxTokens > model.maxOutputTokens)) {
    throw createAIExecutionFailure("provider_request_rejected");
  }

  return { max_tokens: maxTokens, thinking };
}
