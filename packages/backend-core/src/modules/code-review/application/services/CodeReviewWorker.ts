export interface CodeReviewWorkerCycleResult {
  readonly processed: number;
  readonly failed: number;
}

export interface CodeReviewWorker {
  runCycle(abortSignal?: AbortSignal): Promise<CodeReviewWorkerCycleResult>;
}
