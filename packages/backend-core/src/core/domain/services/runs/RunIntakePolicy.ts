import { RunDispatchClass } from "./RunSchedulingPolicy.js";

export interface RunDispatchNowDecision {
  action: "dispatch";
  dispatchClass: RunDispatchClass;
  queueName?: string;
  observedQueueDepth?: number;
  observedActiveCount?: number;
  observedOldestQueuedAgeMs?: number;
}

export interface DeferRunDispatchDecision {
  action: "defer";
  statusDetail: "queued_backpressure";
  reason: "queue_pressure";
  pressureLevel: "elevated" | "critical";
  queueName?: string;
  observedQueueDepth?: number;
  observedActiveCount?: number;
  observedOldestQueuedAgeMs?: number;
}

export type RunIntakeDecision =
  | RunDispatchNowDecision
  | DeferRunDispatchDecision;

export interface RunIntakePolicy {
  evaluateInteractiveDispatch(): Promise<RunIntakeDecision>;
}
