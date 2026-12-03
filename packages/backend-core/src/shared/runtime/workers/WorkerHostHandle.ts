export interface WorkerHostHandle {
  stop(): Promise<void>;
}