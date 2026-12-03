export type RunStreamTracingMode = "off" | "aggregate" | "sampled";

export type RunStreamObservationStage =
  | "provider_event"
  | "chat_event_consumed"
  | "sequence_allocation"
  | "live_event_publish"
  | "durable_append"
  | "event_bus_publish"
  | "event_bus_dispatch"
  | "sse_write";

export type RunStreamObservationTransport =
  | "provider"
  | "in_memory"
  | "redis"
  | "sse";

export type RunStreamObservationSource = "local" | "remote" | "worker" | "api";

export interface RunStreamObservation {
  runId?: string;
  sequence?: number;
  eventType: string;
  stage: RunStreamObservationStage;
  transport?: RunStreamObservationTransport;
  source?: RunStreamObservationSource;
  durationMs?: number;
  bytes?: number;
}

export type RunStreamTerminalOutcome = "completed" | "failed" | "cancelled";

export function getRunStreamTerminalOutcome(
  eventType: string,
): RunStreamTerminalOutcome | undefined {
  switch (eventType) {
    case "run.completed":
      return "completed";
    case "run.failed":
    case "error":
      return "failed";
    case "run.cancelled":
      return "cancelled";
    default:
      return undefined;
  }
}

export interface RunStreamObservabilityRecorder {
  observe(observation: RunStreamObservation): void;
  complete(runId: string, outcome: RunStreamTerminalOutcome): void;
  flush(): void;
  stop(): Promise<void>;
}

export const NOOP_RUN_STREAM_OBSERVABILITY_RECORDER: RunStreamObservabilityRecorder = {
  observe: () => undefined,
  complete: () => undefined,
  flush: () => undefined,
  stop: async () => undefined,
};
