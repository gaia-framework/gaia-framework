import { accountedOutputTokens } from '../../../../domain/services/models/ModelService.js';
import type { LLMInfo } from '../../../../domain/models/llms/LLMInfo.js';
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";
import { createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import type { ModelRequestUsage } from '../../../../domain/models/runs/ModelRequestUsage.js';

export function isDelegatedModelRequest(context?: ToolExecutionContext): boolean {
  return context?.subagentCoordination === true || context?.subagentBudget === true;
}

export function isAccountedModelRequest(context?: ToolExecutionContext): boolean {
  return isDelegatedModelRequest(context) || context?.execution?.version === 1;
}

/** One physical provider request per durable budget reservation. */
export function modelRequestOptions(signal?: AbortSignal | null, context?: ToolExecutionContext) {
  if (!signal && !isAccountedModelRequest(context)) return undefined;

  return {
    ...(signal ? { signal } : {}),
    ...(isAccountedModelRequest(context) ? { maxRetries: 0 } : {}),
  };
}

export function delegatedOutputCap(maxTokens?: number | null, context?: ToolExecutionContext) {
  return maxTokens ?? (isAccountedModelRequest(context) ? 8192 : undefined);
}

/** A direct call without settings must still fit any existing durable reservation. */
export function providerOutputTokens(model: LLMInfo | undefined, requestedMaxTokens?: number | null, context?: ToolExecutionContext): number {
  if (requestedMaxTokens != null) return requestedMaxTokens;

  return Math.min(accountedOutputTokens(model), delegatedOutputCap(undefined, context) ?? Infinity);
}

export function contextSummaryOutputCap(modelLimit: number | undefined, reservedTokens: number, context?: ToolExecutionContext): number | undefined {
  return isAccountedModelRequest(context) ? Math.min(modelLimit ?? reservedTokens, reservedTokens) : modelLimit;
}

/** Summary requests need an independent admission; a continuation reservation is already in flight. */
export async function reserveContextSummary(maxTokens: number, context?: ToolExecutionContext): Promise<((usage: ModelRequestUsage) => Promise<void>) | undefined> {
  if (!isAccountedModelRequest(context)) return undefined;

  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || !context?.reserveAdditionalModelRequest) {
    throw createAIExecutionFailure('provider_request_rejected');
  }

  return context.reserveAdditionalModelRequest(maxTokens);
}
