import { inject, injectable } from "inversify";
import { RunExecutionSnapshotRepository } from "../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import {
  RecoverableRunExecution,
  RunRecoveryCursor,
  RunExecutionSnapshot,
} from "../../../../domain/models/runs/RunExecutionSnapshot.js";
import { StartRunInput } from "../../../../domain/services/runs/RunEngine.js";
import { RunExecutionSnapshotDao } from "../../dao/RunExecutionSnapshotDao.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class RunExecutionSnapshotRepositoryImpl
  implements RunExecutionSnapshotRepository
{
  constructor(
    @inject(CoreTypes.RunExecutionSnapshotDao)
    private readonly runExecutionSnapshotDao: RunExecutionSnapshotDao,
  ) {}

  save(runId: string, input: Omit<StartRunInput, "executionControl">) {
    return this.runExecutionSnapshotDao.save(runId, input);
  }

  getByRunId(runId: string): Promise<RunExecutionSnapshot | null> {
    return this.runExecutionSnapshotDao.getByRunId(runId);
  }

  deleteByRunId(runId: string): Promise<void> {
    return this.runExecutionSnapshotDao.deleteByRunId(runId);
  }

  listRecoverableRuns(asOf: Date, limit: number, after?: RunRecoveryCursor, scope?: 'delegated'): Promise<RecoverableRunExecution[]> {
    return this.runExecutionSnapshotDao.listRecoverableRuns(asOf, limit, after, scope);
  }

  deleteTerminalSnapshotsOlderThan(cutoff: Date, limit: number): Promise<number> {
    return this.runExecutionSnapshotDao.deleteTerminalSnapshotsOlderThan(
      cutoff,
      limit,
    );
  }
}
