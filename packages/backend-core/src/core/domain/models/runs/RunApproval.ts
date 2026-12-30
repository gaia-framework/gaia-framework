import type { ToolArgumentDisplay } from "../tools/ToolArgumentDisplay.js";
import type { RunEvent } from './RunEvent.js';

export type RunApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

/** Trusted voice coordinator authority; never accepted from an HTTP decision body or persisted as audit data. */
export interface RunApprovalVoiceChildAuthority {
  sessionId: string;
  conversationId: string;
  epoch: number;
  generation: number;
  contextRevision: number;
  parentDelegationId: string;
  decisionDelegationId: string;
  messageId: string;
  taskId: string;
  taskRevision: number;
  parentRunId: string;
  rootRunId: string;
  childRunId: string;
  subagentId: string;
  childConversationId: string;
  admissionSequence: number;
  checkpointId: string;
  fingerprint: string;
}

export type RunApprovalCheckpointStatus = 'waiting' | 'approved' | 'rejected' | 'executing' | 'context_wait' | 'consumed';

export type BuiltInRunApprovalProvider =
  | 'openai_responses'
  | 'google_generate_content'
  | 'vertex_generate_content'
  | 'anthropic_messages'
  | 'chat_completions';

export type ExternalRunApprovalProvider = `external:${string}`;

export type RunApprovalProvider = BuiltInRunApprovalProvider | ExternalRunApprovalProvider;

/** Snapshot-only voice checkpoint created before the first provider or tool invocation. */
export const VOICE_ADMISSION_PROVIDER = 'external:voice_admission' as const;

export type RunApprovalProviderContinuationBinding =
  | {
    /** Legacy Anthropic envelope binding retained for pending version-1 checkpoints. */
    transport: string;
    model: string;
  }
  | {
    version: 2;
    model: string;
    codecVersion: number;
  }
  | {
    version: 3;
    model: string;
    codecVersion: number;
    transportIdentity: string;
  };

export type RunToolCallApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected';

export type RunToolCallExecutionStatus = 'pending' | 'executing' | 'succeeded' | 'failed' | 'skipped';

export type RunApprovalJsonValue =
  | string
  | number
  | boolean
  | null
  | RunApprovalJsonValue[]
  | { [key: string]: RunApprovalJsonValue };

export interface RunApprovalGatedToolCall {
  providerCallId: string;
  toolName: string;
  toolArgumentsHash: string;
  summary: string;
  approvalCategory?: string;
  displayArguments?: ToolArgumentDisplay;
  requestedPayloadPreview?: RunApprovalJsonValue;
}

export interface RunToolCallCheckpoint {
  providerCallId: string;
  toolName: string;
  toolArguments: RunApprovalJsonValue;
  toolArgumentsHash: string;
  /** Canonical media identity captured before approval; the approved original hash is unchanged. */
  toolArgumentsStoredHash?: string;
  approvalRequired: boolean;
  /** Prepared arguments must also be used by the initial, unpaused execution. */
  argumentsPrepared?: true;
  approvalStatus: RunToolCallApprovalStatus;
  executionStatus: RunToolCallExecutionStatus;
  output?: RunApprovalJsonValue;
  error?: RunApprovalJsonValue;
  summary?: string;
  approvalCategory?: string;
}

export interface RunToolCallExecutionResult {
  providerCallId: string;
  executionStatus: 'succeeded' | 'failed' | 'skipped';
  output?: RunApprovalJsonValue;
  error?: RunApprovalJsonValue;
}

/** A delivery projection; canonical checkpoint results remain a separate contract. */
export interface RunToolResultDelivery {
  kind: 'original' | 'withheld';
  result: RunToolCallExecutionResult;
}

export interface RunApprovalDecisionAuditMetadata {
  decision: 'approved' | 'rejected';
  decidedByUserId: string;
  decidedAt: string;
  source?: 'http' | 'realtime' | 'system';
  clientClass?: string;
  userAgentHash?: string | null;
  ipHash?: string | null;
  gatedToolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArgumentsHash: string;
    approvalCategory?: string;
  }>;
  completedToolCallsAtDecision: Array<{
    providerCallId: string;
    toolName: string;
    executionStatus: Extract<RunToolCallExecutionStatus, 'succeeded' | 'failed' | 'skipped'>;
    outputHash?: string;
    errorHash?: string;
  }>;
  approvalCategories?: string[];
}

export interface RunApprovalCompletedToolCall {
  providerCallId: string;
  toolName: string;
  executionStatus: Extract<RunToolCallExecutionStatus, 'succeeded' | 'failed' | 'skipped'>;
  displayArguments?: ToolArgumentDisplay;
  requestedPayloadPreview?: RunApprovalJsonValue;
  outputPreview?: RunApprovalJsonValue;
  errorPreview?: RunApprovalJsonValue;
}

export interface RunApprovalRequest {
  id: string;
  runId: string;
  userId: string;
  checkpointId: string;
  approvalBatchHash: string;
  gatedToolCalls: RunApprovalGatedToolCall[];
  status: RunApprovalStatus;
  summary: string;
  metadata?: Record<string, RunApprovalJsonValue> | null;
  createdAt: Date;
  decidedAt?: Date | null;
  decidedByUserId?: string | null;
}

export interface RunApprovalDecision extends RunApprovalRequest {
  /** Present only on the result of a store that committed the event with the decision. */
  readonly decisionEvent?: RunEvent;
}

/** A realtime child decision needs a second authority check before any worker can resume it. */
export function isApprovalDispatchReady(request: RunApprovalRequest, child: boolean): boolean {
  const ready = request.metadata?.voiceChildDispatchReady;
  if (ready === false) return false;
  const audit = request.metadata?.decisionAudit;
  // Older realtime child decisions carry no proof of the final authority check.
  return !child || ready === true || !audit || typeof audit !== 'object'
    || Array.isArray(audit) || audit.source !== 'realtime';
}

export function approvalDecisionEvent(
  request: RunApprovalRequest, decision: 'approved' | 'rejected', id: string, sequence: number,
): RunEvent {
  return {
    id, runId: request.runId, sequence, type: `approval.${decision}`,
    payload: {
      approvalRequestId: request.id,
      checkpointId: request.checkpointId,
      gatedToolCalls: request.gatedToolCalls,
    },
    createdAt: request.decidedAt ?? new Date(),
  };
}

export interface RunApprovalCheckpoint {
  /** Voice context checkpoints carry no approval request and grant no approval. */
  kind?: 'approval' | 'voice_context' | 'subagent' | 'subagent_join' | 'execution';
  durableExecution?: boolean;
  consumedRounds?: number;
  id: string;
  runId: string;
  approvalRequestId: string | null;
  provider: RunApprovalProvider;
  status: RunApprovalCheckpointStatus;
  baseSnapshotRunId: string;
  baseMessageCount: number;
  continuationDelta: RunApprovalJsonValue[];
  toolCalls: RunToolCallCheckpoint[];
  createdAt: Date;
  updatedAt: Date;
  consumedAt?: Date | null;
}

export type RunApprovalCheckpointToolCalls = Pick<RunApprovalCheckpoint, 'id' | 'runId' | 'provider' | 'toolCalls'>;

export interface PendingRunApproval {
  approvalRequestId: string;
  checkpointId: string;
  summary: string;
  status: RunApprovalStatus;
  createdAt: string;
  gatedToolCalls: Array<{
    providerCallId: string;
    toolName: string;
    toolArgumentsHash?: string;
    summary: string;
    approvalCategory?: string;
    displayArguments?: ToolArgumentDisplay;
    requestedPayloadPreview?: RunApprovalJsonValue;
  }>;
  completedToolCalls?: RunApprovalCompletedToolCall[];
}
