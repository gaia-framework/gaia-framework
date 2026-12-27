import { APIConnectionError } from 'openai';
import { RunContextManagementError } from '../../../../../domain/errors/RunContextManagementError.js';
import type {
  ResponsesInputTokenCounter,
  ResponsesProviderTokenCounter,
  ResponsesTokenCountRequest,
} from '../OpenAIResponsesContextAdapter.js';
import { estimateResponsesModelTokens } from './ResponsesContextTokenEstimator.js';

/** Uses the deployment's own count endpoint; local estimates never claim wire-exactness. */
export function createAzureResponsesTokenCounter(baseModel?: string): ResponsesInputTokenCounter {
  // Scope unsupported capability to this execution's counter, never to another endpoint/account.
  let unsupported = false;

  return async (request, signal, providerCount) => {
    signal?.throwIfAborted();
    if (!unsupported && providerCount) {
      try {
        const count = await countNative(providerCount, request, signal);
        signal?.throwIfAborted();
        if (!Number.isSafeInteger(count) || count < 0) throw new RunContextManagementError('invalid_budget');
        return count;
      } catch (error) {
        signal?.throwIfAborted();
        if (!isUnsupportedCounting(error)) throw error;
        unsupported = true;
      }
    }

    return estimateResponsesModelTokens(request, baseModel, signal);
  };
}

async function countNative(
  providerCount: ResponsesProviderTokenCounter,
  request: ResponsesTokenCountRequest,
  signal?: AbortSignal,
) {
  try {
    return await providerCount(request, signal);
  } catch (error) {
    signal?.throwIfAborted();
    // The adapter disables SDK retries. Repeat only the read-only count
    // after a connection failure, without replaying model or tool calls.
    if (!(error instanceof APIConnectionError)) throw error;
    return providerCount(request, signal);
  }
}

function isUnsupportedCounting(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = 'status' in error ? error.status : undefined;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';

  // Do not turn authentication, throttling, transient failures, missing deployments
  // or arbitrary invalid payloads into a cached "unsupported" capability.
  return status === 501 || (status === 400 && /(?:model|operation) is not supported|unsupported operation/i.test(message));
}
