import { CreateRunRequestDto } from "../../dtos/runs/CreateRunRequestDto.js";
import type { WatcherRunIdentity, WorkflowRunIdentity } from './AutomationRunIdentity.js';
import { Run } from "../../../domain/models/runs/Run.js";
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import { RunRecoverySnapshot } from "../../../domain/models/runs/RunRecoverySnapshot.js";
import { RunApprovalDecisionAuditInput } from "../../../domain/services/runs/RunApprovalService.js";
import type { RunCancellationResult } from "../../../domain/services/runs/RunEngine.js";

import type { RunToolCallExecutionResult, PendingRunApproval } from "../../../domain/models/runs/RunApproval.js";
import type { RunExecutionStatusDto } from '../../dtos/runs/RunExecutionStatusDto.js';
import type { RunExecutionPolicyExtension, RunExecutionPolicyRevision } from '../../../domain/ports/repositories/runs/RunExecutionPolicyRepository.js';
import type { ExtendSubagentBudgetInput, SubagentExecutionBudget } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';

export type { WatcherRunIdentity, WorkflowRunIdentity } from './AutomationRunIdentity.js';

export interface RunAppService {
  createWatcherRun(dto: CreateRunRequestDto, identity: WatcherRunIdentity): ReturnType<RunAppService['createRun']>;
  createWorkflowRun(dto: CreateRunRequestDto, identity: WorkflowRunIdentity): ReturnType<RunAppService['createRun']>;
  getRunToolResult?(runId: string, userId: string, checkpointId: string, providerCallId: string): Promise<RunToolCallExecutionResult | null>;
  getRunExecutionStatus?(runId: string, userId: string): Promise<RunExecutionStatusDto | null>;
  /** Internal Code journal reconciliation. Separate from the public execution status. */
  getRunSteeringSequence?(runId: string, userId: string, conversationId: string): Promise<number | null>;
  resumeInterruptedRun?(runId: string, userId: string): Promise<void>;
  extendExecutionPolicy?(runId: string, userId: string, extension: RunExecutionPolicyExtension): Promise<RunExecutionPolicyRevision>;
  extendSharedBudget?(runId: string, userId: string, extension: Omit<ExtendSubagentBudgetInput, 'now'>): Promise<SubagentExecutionBudget>;
  getPendingRunApproval(runId: string, userId: string): Promise<PendingRunApproval | null>;
  resumeVoiceTask(runId: string, userId: string): Promise<void>;
  notifyVoiceTaskInput(runId: string, userId: string): Promise<void>;
  createRun(dto: CreateRunRequestDto, captureOwnerTurn?: true): Promise<{
    runId: string;
    conversationId: string;
    triggerMessageId: string;
    status: string;
  }>;
  getRun(runId: string, userId: string): Promise<Run | null>;
  listRuns(conversationId: string, userId: string, limit?: number, hasSubagents?: boolean, activeOnly?: boolean): Promise<Run[]>;
  getRunRecovery(runId: string, userId: string): Promise<RunRecoverySnapshot | null>;
  getRunEvents(runId: string, userId: string, after?: number): Promise<RunEvent[]>;
  resolveRunEventForDelivery(event: RunEvent): Promise<RunEvent>;
  getRunResult(runId: string, userId: string): Promise<any>;
  /** Returns the IDs of additional private working copies claimed for deletion. */
  releaseTransientInputMedia(runId: string, userId: string, mediaIds: string[]): Promise<string[]>;
  approveRunApproval(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<void>;
  rejectRunApproval(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<void>;
  cancelRun(runId: string, userId: string): Promise<RunCancellationResult>;
}
