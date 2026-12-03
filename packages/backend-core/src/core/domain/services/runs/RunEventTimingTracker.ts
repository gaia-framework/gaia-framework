export interface RunEventTimingTracker {
  recordAppendCompleted(runId: string, sequence: number, timestampMs: number): void;
  getAppendCompletedAt(runId: string, sequence: number): number | undefined;
}