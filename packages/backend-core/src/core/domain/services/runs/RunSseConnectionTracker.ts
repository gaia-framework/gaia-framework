export interface RunSseConnectionTracker {
  register(runId: string): () => void;
}