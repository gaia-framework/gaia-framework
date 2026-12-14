import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import {
  latencyEnabled,
  observeLatency,
  type LatencyContext,
  type LatencyLogger
} from '../../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

export interface OpenAIApprovalContinuationDiagnosticContext {
  expected: ResponseInputItem[];
  context: LatencyContext & { continuationIndex: number };
}

/** Observe only exact-note equality at the SDK boundary; never retain request content. */
export function observeOpenAIApprovalContinuationContext(
  logger: LatencyLogger | undefined,
  expected: ResponseInputItem[] | undefined,
  input: unknown,
  context: LatencyContext & { continuationIndex: number },
): void {
  if (!logger || !latencyEnabled(logger) || expected === undefined)
    return;

  try {
    const inspectionComplete = Array.isArray(input) && input.length <= 4096 && expected.length <= 1;
    let matchedCount = 0;

    if (inspectionComplete) {
      for (const item of input) {
        if (item && typeof item === 'object' && expected.some(note =>
          'role' in note && 'content' in note && item.role === note.role && item.content === note.content))
          matchedCount++;
      }
    }

    observeLatency(logger, 'model.approval_context', {
      ...context,
      approvalContextExpectedCount: expected.length,
      approvalContextMatchedCount: matchedCount,
      approvalContextInspectionComplete: inspectionComplete,
      approvalContextPresent: inspectionComplete && matchedCount > 0,
      approvalContextMatches: inspectionComplete && matchedCount === expected.length,
    });
  } catch {
    // Optional diagnostics must never change the provider request or its outcome.
  }
}
