import { RunRecoveryProjection } from '../../../domain/models/runs/RunRecoveryProjection.js';

export interface RunRecoveryProjectionDao {
  getByRunId(runId: string): Promise<RunRecoveryProjection | null>;
  saveIfSequenceAdvances(projection: RunRecoveryProjection): Promise<boolean>;
  saveIfSequenceIsCurrentOrNewer(projection: RunRecoveryProjection): Promise<boolean>;
  deleteTerminalProjectionsOlderThan(cutoff: Date, limit: number): Promise<number>;
}