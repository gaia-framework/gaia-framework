export type RunCancellationListener = () => void;

export interface RunCancellationBus {
  publish(runId: string): Promise<void>;
  subscribe(runId: string, listener: RunCancellationListener): Promise<() => void>;
  stop?(): Promise<void>;
}
