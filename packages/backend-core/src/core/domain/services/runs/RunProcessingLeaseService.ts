import type { RunExecutionAuthority } from '../../models/runs/RunExecutionSettings.js';

export interface RunProcessingLeaseService {
  readonly durable?: boolean;
  getLeaseDurationMs(): number;
  tryAcquire(runId: string, ownerId: string): Promise<boolean>;
  renew(runId: string, ownerId: string): Promise<boolean>;
  release(runId: string, ownerId: string): Promise<void>;

  /** Undefined explicitly denotes a valid process-local lease; absent capability grants no mutation authority. */
  getMutationAuthority?(runId: string, ownerId: string): Promise<RunExecutionAuthority | undefined>;
}
