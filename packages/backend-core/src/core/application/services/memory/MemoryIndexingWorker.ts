export interface MemoryIndexingCycleResult {
  readonly reconciled: number;
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly staleCompletions: number;
}

export interface MemoryIndexingWorker {
  runCycle(now?: Date, abortSignal?: AbortSignal): Promise<MemoryIndexingCycleResult>;
}
