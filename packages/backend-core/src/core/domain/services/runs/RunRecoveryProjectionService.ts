import { RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import { Run } from '../../models/runs/Run.js';
import { RunEvent } from '../../models/runs/RunEvent.js';

export interface RunRecoveryProjectionService {
  applyEvent(run: Run, event: RunEvent): Promise<void>;
  refreshFromSnapshot(run: Run, snapshot: RunRecoverySnapshot): Promise<void>;
}