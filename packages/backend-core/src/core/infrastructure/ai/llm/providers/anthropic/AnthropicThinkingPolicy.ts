import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { createAIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import { delegatedOutputCap, isAccountedModelRequest } from "../../execution/ModelRequestPolicy.js";
import type Anthropic from "@anthropic-ai/sdk";
import type { ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';
import {
  getAnthropicReasoningEfforts,
  isEffortWithoutXHighClaudeModel,
  isFullEffortClaudeModel,
  usesSummarizedClaudeThinking,
  type AnthropicReasoningEffort,
} from './AnthropicModelCapabilities.js';

const MANUAL_THINKING_BUDGET_TOKENS = 10_000;
const MINIMUM_MANUAL_THINKING_BUDGET_TOKENS = 1024;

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
  maxTokens?: number | null,
  context?: ToolExecutionContext,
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
    const cap = delegatedOutputCap(maxTokens, context);

    if (isAccountedModelRequest(context) && (!Number.isSafeInteger(cap) || cap! <= MINIMUM_MANUAL_THINKING_BUDGET_TOKENS)) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    const thinkingTokens = isAccountedModelRequest(context)
      ? Math.min(MANUAL_THINKING_BUDGET_TOKENS, cap! - 1) : MANUAL_THINKING_BUDGET_TOKENS;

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

/** Never expand a delegated request beyond its reserved output allowance. */
export function resolveAnthropicMaxTokens(
  maxTokens: number | null | undefined,
  defaultMaxTokens: number | null | undefined,
  minimumMaxTokens: number,
  context?: ToolExecutionContext,
): number {
  const cap = delegatedOutputCap(maxTokens, context);

  if (isAccountedModelRequest(context) && cap! < minimumMaxTokens) {
    throw createAIExecutionFailure("provider_request_rejected");
  }

  return Math.max(cap ?? defaultMaxTokens ?? 2000, minimumMaxTokens);
}
