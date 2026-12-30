import type { RunExecutionAuthority } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { RunToolResultCheckpointPage, RunToolResultListPosition } from '../../../domain/models/runs/RunToolResultDiscovery.js';
import type { RunApprovalVoiceChildAuthority } from '../../../domain/models/runs/RunApproval.js';
import type { RunApprovalDecision } from '../../../domain/models/runs/RunApproval.js';
import { RunApprovalCheckpoint, RunApprovalCheckpointToolCalls, RunApprovalDecisionAuditMetadata, RunApprovalRequest, RunToolCallCheckpoint, RunToolCallExecutionResult } from "../../../domain/models/runs/RunApproval.js";

export interface RunApprovalDao {
  assertVoiceChildApprovalAuthority(params: {
    runId: string; approvalRequestId: string; userId: string; status: 'approved' | 'rejected';
    authority: RunApprovalVoiceChildAuthority;
  }): Promise<void>;
  getLatestCheckpointForRun(runId: string): Promise<RunApprovalCheckpoint | null>;
  suspendCheckpointForVoiceContext(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  createExecutionCheckpoint(checkpoint: RunApprovalCheckpoint, authority: RunExecutionAuthority, mediaReferences?: unknown): Promise<void>;
  createVoiceContextCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<void>;
  deferCheckpointToolCalls(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority): Promise<void>;
  createApprovalWithCheckpoint(params: {
    request: RunApprovalRequest;
    checkpoint: RunApprovalCheckpoint; authority?: RunExecutionAuthority; mediaReferences?: unknown;
  }): Promise<void>;

  getRequestById(approvalRequestId: string): Promise<RunApprovalRequest | null>;
  getCheckpointById(checkpointId: string): Promise<RunApprovalCheckpoint | null>;
  getPendingRequestForRun(runId: string): Promise<RunApprovalRequest | null>;
  getActiveCheckpointForRun(runId: string): Promise<RunApprovalCheckpoint | null>;
  getRejectedToolNames(runId: string): Promise<ReadonlySet<string>>;
  getToolCallCheckpointsForRun(runId: string): Promise<RunApprovalCheckpointToolCalls[]>;
  listOwnedToolResultCheckpoints(runId: string, userId: string, position?: RunToolResultListPosition): Promise<RunToolResultCheckpointPage | null>;
  findRequestForApprovalBatch(params: {
    runId: string;
    approvalBatchHash: string;
  }): Promise<RunApprovalRequest | null>;

  markRequestDecided(params: {
    decisionEventId?: string;
    voiceChildAuthority?: RunApprovalVoiceChildAuthority;
    approvalRequestId: string;
    status: 'approved' | 'rejected';
    decidedByUserId: string;
    decidedAt: Date;
    decisionAudit?: RunApprovalDecisionAuditMetadata;
  }): Promise<RunApprovalDecision | null>;

  updateCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  markCheckpointExecuting(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint | null>;
  markCheckpointConsumedAndClearContinuation(checkpointId: string, authority?: RunExecutionAuthority, retainContinuation?: boolean): Promise<RunApprovalCheckpoint | null>;
  cancelActiveCheckpointAndClearContinuation(runId: string, authority?: RunExecutionAuthority): Promise<void>;
  claimCheckpointToolCallsForExecution(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority): Promise<RunToolCallCheckpoint[]>;
  recordCheckpointToolCallResults(
    checkpointId: string,
    results: RunToolCallExecutionResult[], authority?: RunExecutionAuthority
  ): Promise<RunApprovalCheckpoint>;
}
