export type MaintenanceTaskTrigger = "startup" | "interval";

export interface MaintenanceTaskContext {
  now: Date;
  trigger: MaintenanceTaskTrigger;
  abortSignal?: AbortSignal;
}

export interface MaintenanceTaskResult {
  summary?: string;
  details?: Record<string, unknown>;
}

export interface MaintenanceTask {
  name: string;
  enabled: boolean;
  /** Optional cadence for bounded recovery work; ordinary retention keeps the host default. */
  intervalMs?: number;
  run(
    context: MaintenanceTaskContext,
  ): Promise<MaintenanceTaskResult | void>;
}
