export interface RunEventSequenceGenerator {
  initialize(runId: string, initialSequence?: number): Promise<void>;
  next(runId: string): Promise<number>;
  clear(runId: string): Promise<void>;
}