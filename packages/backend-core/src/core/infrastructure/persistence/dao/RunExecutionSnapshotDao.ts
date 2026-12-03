import {
  RecoverableRunExecution,
  RunRecoveryCursor,
  RunExecutionSnapshot,
} from "../../../domain/models/runs/RunExecutionSnapshot.js";
import { StartRunInput } from "../../../domain/services/runs/RunEngine.js";

export interface RunExecutionSnapshotDao {
  save(runId: string, input: Omit<StartRunInput, "executionControl">): Promise<void>;
  getByRunId(runId: string): Promise<RunExecutionSnapshot | null>;
  deleteByRunId(runId: string): Promise<void>;
  /** Cursor pages ordinary recovery; delegated scope filters parked/unrelated work before LIMIT. */
  listRecoverableRuns(asOf: Date, limit: number, after?: RunRecoveryCursor, scope?: 'delegated'): Promise<RecoverableRunExecution[]>;
  deleteTerminalSnapshotsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
