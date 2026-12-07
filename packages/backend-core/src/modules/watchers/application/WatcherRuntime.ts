import { AppError } from "../../../shared/types/errorTypes.js";
import type { Watcher, WatcherDecision, WatcherInput } from "../domain/Watcher.js";

export class WatcherAttentionRequired extends AppError {
  constructor(message: string) {
    super(409, message, { code: "watcher_needs_attention" });
  }
}
export class WatcherEvaluationPending extends Error {}

export interface WatcherRuntime {
  prepare(
    userId: string,
    input: WatcherInput,
    conversationId?: string,
    selectedFunctionNames?: readonly string[],
  ): Promise<WatcherInput>;

  observe(watcher: Watcher, signal?: AbortSignal): Promise<unknown>;

  evaluate(
    watcher: Watcher,
    previousEvidence: unknown,
    currentEvidence: unknown,
    signal?: AbortSignal,
    checkId?: string,
    timing?: { previousAt?: string; observedAt: string },
  ): Promise<WatcherDecision>;

  /** Repeated calls for a check ID must recover the same notification or Run. */
  deliver(watcher: Watcher, checkId: string, summary: string, signal?: AbortSignal): Promise<string>;
}
