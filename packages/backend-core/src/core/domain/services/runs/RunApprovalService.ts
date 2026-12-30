import type { ContextScope } from '../../models/projects/ContextScope.js';
import type { RunApprovalDecision } from '../../models/runs/RunApproval.js';
import type { RunExecutionSession } from './RunExecutionSession.js';
import type { RunExecutionAuthority } from '../../models/runs/RunExecutionSettings.js';
import { RunApprovalCheckpoint, RunApprovalCompletedToolCall, RunApprovalDecisionAuditMetadata, RunApprovalJsonValue, RunApprovalProvider, RunApprovalProviderContinuationBinding, RunApprovalRequest, PendingRunApproval, RunToolCallCheckpoint, RunToolCallExecutionResult, RunToolResultDelivery } from "../../models/runs/RunApproval.js";
import type { ToolReference } from "../../models/tools/ToolReference.js";
import type { Message, MessageContentInput } from '../../models/messages/Message.js';
import type { RunToolResultListOptions, RunToolResultListPage } from '../../models/runs/RunToolResultDiscovery.js';
import type { RunApprovalVoiceChildAuthority } from '../../models/runs/RunApproval.js';

export interface ToolApprovalPolicy {
  mode: 'allow' | 'always';
  /** Mandatory policies cannot be disabled by deployment or function overrides. */
  mandatory?: boolean;
  /** Evaluate mandatory confirmation for this invocation using server-resolved context. */
  mandatoryWhen?: (args: unknown, scope?: ContextScope) => boolean;
  /** Owner-only approval preview of prepared contents; never a logging policy. */
  preview?: 'exact';
  approvalCategory?: string;
  summary?: string;
}

export interface ToolApprovalEvaluationInput {
  contextScope?: ContextScope;
  subagentBudget?: true;
  subagentCoordination?: true;
  executionSession?: RunExecutionSession;
  voiceTaskCoordination?: true;
  runId: string;
  userId: string;
  toolCallId: string;
  toolName: string;
  toolArguments: RunApprovalJsonValue;
  provider: RunApprovalProvider;
  baseSnapshotRunId: string;
  baseMessageCount: number;
  continuationDelta: RunApprovalJsonValue[];
  continuationProtection?: RunApprovalProviderContinuationBinding;
}

export interface ToolApprovalBatchEvaluationInput {
  contextScope?: ContextScope;
  subagentBudget?: true;
  subagentCoordination?: true;
  executionSession?: RunExecutionSession;
  voiceTaskCoordination?: true;
  runId: string;
  userId: string;
  provider: RunApprovalProvider;
  baseSnapshotRunId: string;
  baseMessageCount: number;
  continuationDelta: RunApprovalJsonValue[];
  continuationProtection?: RunApprovalProviderContinuationBinding;
  toolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArguments: RunApprovalJsonValue;
  }>;
}

export type ToolApprovalEvaluationResult =
  | { kind: 'allow' }
  | {
    kind: 'approval_required';
    approvalRequest: RunApprovalRequest;
    checkpoint: RunApprovalCheckpoint;
  };

export interface RunApprovalDecisionAuditInput {
  /** Internal authority is validated separately and never serialized into decision audit metadata. */
  voiceChildAuthority?: RunApprovalVoiceChildAuthority;
  source?: RunApprovalDecisionAuditMetadata['source'];
  clientClass?: string;
  userAgentHash?: string | null;
  ipHash?: string | null;
}

export interface RunApprovalService {
  assertVoiceChildApprovalAuthority(runId: string, approvalRequestId: string, userId: string,
    status: 'approved' | 'rejected', authority: RunApprovalVoiceChildAuthority): Promise<void>;
  suspendForSubagentJoin(runId: string, proposedCompletion?: Message<MessageContentInput>, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  recordSubagentJoinObservation(checkpointId: string, observation: string, childRunIds: readonly string[], authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  suspendForSubagents(runId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  resolveToolArguments(argumentsValue: RunApprovalJsonValue, userId?: string): Promise<RunApprovalJsonValue>;
  resolveToolResult(output: RunApprovalJsonValue, userId?: string): Promise<RunApprovalJsonValue>;
  resolveProviderContinuation(checkpoint: RunApprovalCheckpoint, binding: RunApprovalProviderContinuationBinding): Promise<RunApprovalJsonValue[]>;
  getOwnedToolResult(runId: string, userId: string, checkpointId: string, providerCallId: string, representation?: 'canonical' | 'resolved'): Promise<RunToolCallExecutionResult | null>;
  getOwnedToolResultForDelivery(runId: string, userId: string, checkpointId: string, providerCallId: string, representation?: 'canonical' | 'resolved'): Promise<RunToolResultDelivery | null>;
  listOwnedToolResults(runId: string, userId: string, options?: RunToolResultListOptions): Promise<RunToolResultListPage | null>;
  completeVoiceToolBatch(runId: string, authority?: RunExecutionAuthority): Promise<void>;
  suspendForVoiceContext(runId: string, authority?: RunExecutionAuthority, boundary?: 'before_first_tool'): Promise<RunApprovalCheckpoint>;
  deferCheckpointToolCalls(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority): Promise<void>;
  getRejectedToolNames(runId: string): Promise<ReadonlySet<string>>;
  requiresApproval(tools?: readonly ToolReference[] | null): boolean;
  evaluateToolCall(input: ToolApprovalEvaluationInput): Promise<ToolApprovalEvaluationResult>;
  evaluateToolCallBatch(input: ToolApprovalBatchEvaluationInput): Promise<ToolApprovalEvaluationResult>;
  getPendingApprovalForRun(runId: string): Promise<PendingRunApproval | null>;
  canResumeChildApproval?(checkpoint: RunApprovalCheckpoint, userId: string): Promise<boolean>;
  getActiveCheckpointForRun(runId: string, recoverSubagent?: true, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint | null>;
  approve(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<RunApprovalDecision>;
  reject(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<RunApprovalDecision>;
  claimCheckpointToolCallsForExecution(checkpointId: string, providerCallIds: string[],
    authority?: RunExecutionAuthority, signal?: AbortSignal): Promise<RunToolCallCheckpoint[]>;
  recordCheckpointToolCallResults(
    checkpointId: string,
    results: RunToolCallExecutionResult[], authority?: RunExecutionAuthority
  ): Promise<RunApprovalCheckpoint>;
  markCheckpointExecuting(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  markCheckpointConsumed(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint>;
  cancelActiveCheckpoint(runId: string, authority?: RunExecutionAuthority): Promise<void>;
  hashToolArguments(toolArguments: RunApprovalJsonValue): string;
  buildCompletedToolCalls(checkpoint: RunApprovalCheckpoint): RunApprovalCompletedToolCall[];
}
