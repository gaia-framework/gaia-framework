export type RunDispatchClass = "interactive" | "recovery";

export interface ResolveRunDispatchInput {
  dispatchClass?: RunDispatchClass;
  queuedAt?: Date;
}

export interface RunDispatchTarget {
  dispatchClass: RunDispatchClass;
  queueName: string;
  queuePrefix: string;
  priority?: number;
}

export interface RunWorkerQueueConfig extends RunDispatchTarget {
  enabled: boolean;
  concurrency: number;
}

export interface RunSchedulingPolicy {
  resolveDispatch(input?: ResolveRunDispatchInput): RunDispatchTarget;
  listWorkerQueues(): RunWorkerQueueConfig[];
}