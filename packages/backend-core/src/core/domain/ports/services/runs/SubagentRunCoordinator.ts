import type { SubagentModelUsage } from '../../repositories/subagents/SubagentRepository.js';
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';
import type { RecoverableSubagentFinalization, SubagentCompletion, SubagentFinalization } from '../../../models/subagents/Subagent.js';

export interface SubagentJoinSnapshot {
  observation: string;
  /** Only child results represented as terminal in this exact observation. */
  completedChildRunIds: string[];
}

export interface SubagentRunCoordinator {
  getProgressObservation?(runId: string, userId: string, childRunIds: readonly string[], receiptId: string): Promise<string>;
  hasPendingProgress?(runId: string, userId: string): Promise<boolean>;
  assertToolAllowed(runId: string, userId: string, toolName: string): Promise<void>;
  beginParentFinalization(runId: string, userId: string, completion: SubagentCompletion,
    authority?: RunExecutionAuthority): Promise<SubagentFinalization>;
  recoverFinalization(runId: string, userId: string): Promise<RecoverableSubagentFinalization | undefined>;
  reserveModelRequest(runId: string, userId: string, maxTokens?: number, requestId?: string, reviewModel?: string): Promise<string | undefined>;
  settleModelRequest(runId: string, userId: string, reservationId: string, usage?: SubagentModelUsage): Promise<void>;
  getOutstandingChildRunIds(runId: string, userId: string): Promise<string[]>;
  isReadyToResume(runId: string, userId: string, source?: 'execution'): Promise<boolean>;
  notifyWaitRegistered?(runId: string, userId: string): Promise<void>;
  park(runId: string, userId: string, childRunIds: readonly string[], reason: 'tool_wait' | 'join',
    matchMode: 'any' | 'all', checkpointId: string, authority?: RunExecutionAuthority, decisionRevision?: number): Promise<void>;
  onRunTerminal(runId: string, userId: string): Promise<void>;
  getJoinSnapshot(runId: string, userId: string, requestedChildRunIds?: readonly string[]): Promise<SubagentJoinSnapshot>;
  getJoinObservation(runId: string, userId: string, requestedChildRunIds?: readonly string[], options?: {
    /** Rebuild bounded previously acknowledged recovery context without changing delivery receipts. */
    includeObserved?: boolean;
    /** Keep a frozen current join separate from historical recovery context. */
    excludeChildRunIds?: readonly string[];
    /** Residual room after a frozen current join; historical JSON stays valid within this bound. */
    maxObservationLength?: number;
    /** Only checkpointed tool output: persist full text before joint model-context projection. */
    completeResults?: boolean;
  }): Promise<string>;
  acknowledgeJoinResults(runId: string, userId: string, childRunIds: readonly string[]): Promise<void>;
}
