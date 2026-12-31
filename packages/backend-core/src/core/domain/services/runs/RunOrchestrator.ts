import { StartRunInput } from "./RunEngine.js";
import { RunDispatchClass } from "./RunSchedulingPolicy.js";

export interface DispatchRunResult {
  executionId?: string;
  queueName?: string;
  dispatchClass?: RunDispatchClass;
  priority?: number;
}

export interface DispatchRunOptions {
  /** Each decision needs its own delivery, even while the previous job is parking. */
  approvalRequestId?: string;
  dispatchClass?: RunDispatchClass;
  queuedAt?: Date;
}

export interface RunOrchestrator {
  dispatchRun(
    input: StartRunInput,
    options?: DispatchRunOptions,
  ): Promise<DispatchRunResult>;
}
