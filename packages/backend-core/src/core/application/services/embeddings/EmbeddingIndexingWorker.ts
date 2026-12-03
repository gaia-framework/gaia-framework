export interface EmbeddingIndexingCycleResult {
  readonly reconciled: number;
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly staleCompletions: number;
  readonly activated: number;
}

export interface EmbeddingIndexingWorker {
  runCycle(now?: Date, abortSignal?: AbortSignal): Promise<EmbeddingIndexingCycleResult>;
}
