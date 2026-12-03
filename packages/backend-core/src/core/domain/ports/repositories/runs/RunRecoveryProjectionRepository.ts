import { RunRecoveryProjection } from '../../../models/runs/RunRecoveryProjection.js';

export interface RunRecoveryProjectionRepository {
  getByRunId(runId: string): Promise<RunRecoveryProjection | null>;
  saveIfSequenceAdvances(projection: RunRecoveryProjection): Promise<boolean>;
  saveIfSequenceIsCurrentOrNewer(projection: RunRecoveryProjection): Promise<boolean>;
  deleteTerminalProjectionsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
