import type { RunRecoverySnapshot } from '../../models/runs/RunRecoverySnapshot.js';
import type { RunApprovalCheckpointToolCalls } from '../../models/runs/RunApproval.js';

export interface RunToolInvocationLifecycle {
  publish(runId: string, providerCallIds: readonly string[], status: 'approved' | 'rejected' | 'executing'): Promise<void>;
  publishCheckpointResults(checkpoint: RunApprovalCheckpointToolCalls, providerCallIds: readonly string[]): Promise<void>;
  recover(snapshot: RunRecoverySnapshot): Promise<RunRecoverySnapshot>;
}
