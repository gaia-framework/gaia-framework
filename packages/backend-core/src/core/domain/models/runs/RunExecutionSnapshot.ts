import { StartRunInput } from "../../services/runs/RunEngine.js";
import { Run } from "./Run.js";

export type PersistedStartRunInput = Omit<StartRunInput, "executionControl">;

export interface RunExecutionSnapshot {
  runId: string;
  input: PersistedStartRunInput;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecoverableRunExecution {
  run: Run;
  input: PersistedStartRunInput;
  leaseOwnerId?: string | null;
  leaseExpiresAt?: Date | null;
}

export interface RunRecoveryCursor {
  updatedAt: Date;
  runId: string;
}
