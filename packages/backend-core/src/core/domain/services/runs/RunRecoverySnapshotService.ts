import { RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import { Run } from '../../models/runs/Run.js';

export interface RunRecoverySnapshotService {
  getSnapshot(run: Run): Promise<RunRecoverySnapshot>;
}