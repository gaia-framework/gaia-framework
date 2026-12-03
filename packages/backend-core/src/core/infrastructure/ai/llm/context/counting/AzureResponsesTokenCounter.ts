import { RunContextManagementError } from '../../../../../domain/errors/RunContextManagementError.js';
import type { ResponsesInputTokenCounter } from '../OpenAIResponsesContextAdapter.js';
import { estimateResponsesRequestTokens } from './ResponsesContextTokenEstimator.js';
import { estimateTextRequestTokens } from './TextRequestTokenEstimator.js';

/** Uses the deployment's own count endpoint; local estimates never claim wire-exactness. */
export function createAzureResponsesTokenCounter(baseModel?: string): ResponsesInputTokenCounter {
  // Scope unsupported capability to this execution's counter, never to another endpoint/account.
  let unsupported = false;

  return async (request, signal, providerCount) => {
    signal?.throwIfAborted();
    if (!unsupported && providerCount) {
      try {
        const count = await providerCount(request, signal);
        signal?.throwIfAborted();
        if (!Number.isSafeInteger(count) || count < 0) throw new RunContextManagementError('invalid_budget');
        return count;
      } catch (error) {
        signal?.throwIfAborted();
        if (!isUnsupportedCounting(error)) throw error;
        unsupported = true;
      }
    }

    // Validate media before a text-only estimate; unknown decoded cost is not zero.
    estimateResponsesRequestTokens(request, signal);
    return estimateTextRequestTokens(request, baseModel, signal);
  };
}

function isUnsupportedCounting(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = 'status' in error ? error.status : undefined;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';

  // Do not turn authentication, throttling, transient failures, missing deployments
  // or arbitrary invalid payloads into a cached "unsupported" capability.
  return status === 501 || (status === 400 && /(?:model|operation) is not supported|unsupported operation/i.test(message));
}
