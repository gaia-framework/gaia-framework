export type ContextBudgetSnapshot = {
  inputTokens: number;
  windowTokens: number;
  reservedOutputTokens: number;
  usableTokens: number;
  accuracy: 'measured' | 'estimated';
};

/** Provider-owned operations on the model's working input, never conversation history. */
export interface RunContextAdapter<T> {
  /** Custom providers using opaque native inputs can opt in at subsequent model boundaries. */
  readonly steeringUserMessage?: (text: string) => T;
  /** Provenance of the last count. Conservative when a counter may fall back. */
  readonly countAccuracy?: ContextBudgetSnapshot['accuracy'];
  /** Present only for portable input; never expose a canonical native compacted window here. */
  readonly mediaContext?: {
    /** True only when this request exposes both authorized retrieval functions. */
    readonly retirementAllowed?: boolean;
    readonly codec: import('./RunMediaContextCodec.js').RunMediaContextCodec<T>;
    partition(items: readonly T[]): { pinned: T[]; history: T[]; recent: T[] };
  };
  readonly toolResults?: import('../../../services/runs/RunToolResultContext.js').RunToolResultProjector<T>;
  readonly contextWindowTokens?: number;
  readonly reservedOutputTokens: number;
  /** Optional non-secret transport identity for provider-bound opaque state. */
  readonly continuationIdentity?: string;

  /** Includes instructions, tool definitions and media in addition to input items. */
  countTokens(items: readonly T[], signal?: AbortSignal): Promise<number>;

  /** Called at a complete tool-batch boundary; the optional resolved window bounds summary requests. */
  compact(items: readonly T[], targetInputTokens: number, signal?: AbortSignal, effectiveContextWindowTokens?: number): Promise<T[]>;

  /** Best-effort text reduction; preserves opaque content and never establishes total fit. */
  compactUncountableContent?(items: readonly T[], budget: { trigger: number; target: number; window: number }, signal?: AbortSignal): Promise<{ items: T[]; compacted: boolean }>;
}

export interface RunContextSettings {
  readonly mode: 'disabled' | 'auto';
  /** New automatic Runs preserve uncountable content by default. Older snapshots retain strict pause. */
  readonly unsupportedContent?: 'pause' | 'preserve' | 'compact_text';
  readonly contextWindowTokens?: number;
  readonly triggerRatio?: number;
  readonly targetRatio?: number;
}
