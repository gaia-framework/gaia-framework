import type { RunApprovalJsonValue } from './RunApproval.js';
import type { RunExecutionBinding, RunExecutionInputBoundary } from '../../services/runs/RunExecutionSession.js';

export interface RunContinuationState {
  version: 1;
  revision: number;
  runId: string;
  rounds: number;
  compactions: number;
  contextCountingSkips?: number;
  /** Last retrieval batch already materialized in the saved working context. */
  appliedMediaReads?: string[];
  /** Highest contiguous instruction sequence included in the protected working input. */
  steeringSequence?: number;
  contextRecoveryBoundary?: string;
  binding?: RunExecutionBinding;
  externalProviderBinding?: RunExecutionBinding;
  checkpointId?: string;
  inputBoundary?: RunExecutionInputBoundary;
  /** A custom adapter may replace the initial GAIA messages with its own wire format. */
  canonicalProviderInput?: true;
  workingContext?: RunApprovalJsonValue[];
}
