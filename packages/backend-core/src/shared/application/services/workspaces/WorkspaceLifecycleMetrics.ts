export interface WorkspaceLifecycleMetrics {
  incrementCounter(name: string, value?: number, attributes?: Record<string, string | number | boolean>): void;
  setGauge(name: string, value: number, attributes?: Record<string, string | number | boolean>): void;
}
