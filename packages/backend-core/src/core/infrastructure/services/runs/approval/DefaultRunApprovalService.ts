import { resolveToolApprovalPolicy, toolApprovalsEnabled } from './resolveToolApprovalPolicy.js';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkspaceToolPreparationPending } from '../../../../../shared/infrastructure/persistence/WorkspaceToolClaimGate.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { bindImageEditSelection } from '../../../../domain/services/media/ImageEditPolicy.js';
import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';
import { isOperationCancelledError } from '../../../../domain/errors/OperationCancelledError.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import {
  VOICE_ADMISSION_PROVIDER, isApprovalDispatchReady, type PendingRunApproval,
  type RunApprovalCheckpoint, type RunApprovalCompletedToolCall, type RunApprovalDecision,
  type RunApprovalDecisionAuditMetadata, type RunApprovalGatedToolCall, type RunApprovalJsonValue,
  type RunApprovalProviderContinuationBinding, type RunApprovalRequest,
  type RunApprovalVoiceChildAuthority, type RunToolCallCheckpoint, type RunToolCallExecutionResult,
  type RunToolResultDelivery,
} from '../../../../domain/models/runs/RunApproval.js';
import { createHash } from "node:crypto";
import { AIExecutionFailure, createAIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from "uuid";
import { ConfigService } from "@gaia-framework/config";
import { isCancelledToolCall } from '../../../../domain/models/runs/RunToolCallCancellation.js';
import type { RunApprovalRepository } from "../../../../domain/ports/repositories/runs/RunApprovalRepository.js";
import { RunApprovalDecisionAuditInput, RunApprovalService, ToolApprovalBatchEvaluationInput, ToolApprovalEvaluationInput, ToolApprovalEvaluationResult, ToolApprovalPolicy } from "../../../../domain/services/runs/RunApprovalService.js";
import { ToolArgumentDisplayService } from "../../../../domain/services/tools/ToolArgumentDisplayService.js";
import type { ContentMediaService } from "../../../../domain/ports/services/media/ContentMediaService.js";
import type { RunApprovalContinuationProtector } from "../../../../domain/ports/services/runs/RunApprovalContinuationProtector.js";
import { ToolRegistry } from "../../../ai/tools/registry/ToolRegistry.js";
import CoreTypes from "../../../di/types.js";
import type { RunToolInvocationLifecycle } from '../../../../domain/services/runs/RunToolInvocationLifecycle.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { RunExecutionSnapshotRepository } from '../../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { encodeSubagentCompletion, encodeSubagentJoinObservation, readSubagentJoinObservation, SUBAGENT_COMPLETION_PROVIDER } from '../../../../domain/services/runs/SubagentJoinContinuation.js';
import type { Message, MessageContentInput } from '../../../../domain/models/messages/Message.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunToolResultListOptions, RunToolResultListPage } from '../../../../domain/models/runs/RunToolResultDiscovery.js';
import { discoverRunToolResults } from './RunToolResultDiscovery.js';
import { projectWorkspaceGuiToolResult } from '../../../../domain/services/tools/WorkspaceGuiToolResultProjection.js';

@injectable()
export class DefaultRunApprovalService implements RunApprovalService {
  assertVoiceChildApprovalAuthority(runId: string, approvalRequestId: string, userId: string,
    status: 'approved' | 'rejected', authority: RunApprovalVoiceChildAuthority): Promise<void> {
    return this.runApprovalRepository.assertVoiceChildApprovalAuthority({ runId, approvalRequestId, userId, status, authority });
  }

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.RunApprovalRepository) private readonly runApprovalRepository: RunApprovalRepository,
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.RunApprovalContinuationProtector) @optional()
    private readonly continuationProtector?: RunApprovalContinuationProtector,
    @inject(CoreTypes.RunToolInvocationLifecycle) @optional()
    private readonly invocationLifecycle?: RunToolInvocationLifecycle,
    @inject(CoreTypes.LoggerService) @optional()
    private readonly loggerService?: LoggerService,
    @inject(CoreTypes.RunExecutionSnapshotRepository) @optional()
    private readonly snapshots?: RunExecutionSnapshotRepository,
    @inject(CoreTypes.RunRepository) @optional()
    private readonly runs?: RunRepository,
  ) {}

  private readonly toolArgumentDisplayService = new ToolArgumentDisplayService();

  async resolveToolArguments(argumentsValue: RunApprovalJsonValue, userId?: string): Promise<RunApprovalJsonValue> {
    return await this.contentMediaService.resolveStructuredMedia(argumentsValue, 'model_input', userId) as RunApprovalJsonValue;
  }

  async resolveToolResult(output: RunApprovalJsonValue, userId?: string): Promise<RunApprovalJsonValue> {
    return await this.contentMediaService.resolveStructuredMedia(output, 'model_input', userId) as RunApprovalJsonValue;
  }

  async resolveProviderContinuation(checkpoint: RunApprovalCheckpoint, binding: RunApprovalProviderContinuationBinding): Promise<RunApprovalJsonValue[]> {
    try {
      if (!this.continuationProtector) throw new RunContextManagementError('unsupported');

      const canonical = this.continuationProtector.unprotect({ checkpoint, binding });
      const userId = (await this.runs?.getById(checkpoint.runId))?.userId;
      const resolved = await this.contentMediaService.resolveStructuredMedia(canonical, 'model_input', userId);

      if (!Array.isArray(resolved)) throw new RunContextManagementError('invalid_compaction');

      return resolved as RunApprovalJsonValue[];
    } catch (error) {
      if (error instanceof RunContextManagementError || isOperationCancelledError(error)) throw error;

      // Authentication, codec or media resolution failures must preserve the saved
      // continuation for operator repair rather than terminate or restart the Run.
      throw new RunContextManagementError('continuation_unavailable');
    }
  }

  async getOwnedToolResult(
    runId: string,
    userId: string,
    checkpointId: string,
    providerCallId: string,
    representation: 'canonical' | 'resolved' = 'resolved',
  ): Promise<RunToolCallExecutionResult | null> {
    const call = await this.findOwnedTerminalToolCall(runId, userId, checkpointId, providerCallId);
    if (!call) return null;
    return {
      providerCallId,
      executionStatus: call.executionStatus as RunToolCallExecutionResult['executionStatus'],
      output: representation === 'canonical' ? call.output : await this.resolveApprovalValue(call.output, userId),
      error: call.error,
    };
  }

  async getOwnedToolResultForDelivery(
    runId: string, userId: string, checkpointId: string, providerCallId: string,
    representation: 'canonical' | 'resolved' = 'resolved',
  ): Promise<RunToolResultDelivery | null> {
    const call = await this.findOwnedTerminalToolCall(runId, userId, checkpointId, providerCallId);
    if (!call) return null;
    const projection = projectWorkspaceGuiToolResult(call.toolName, {
      providerCallId, executionStatus: call.executionStatus as RunToolCallExecutionResult['executionStatus'],
      output: call.output, error: call.error,
    });
    if (projection.kind === 'withheld' || representation === 'canonical') return projection;

    return { kind: 'original', result: {
      ...projection.result, output: await this.resolveApprovalValue(projection.result.output, userId),
    } };
  }

  private async findOwnedTerminalToolCall(
    runId: string, userId: string, checkpointId: string, providerCallId: string,
  ): Promise<RunToolCallCheckpoint | null> {
    const run = await this.runs?.getById(runId);

    if (run?.userId !== userId) {
      return null;
    }

    const checkpoint = await this.runApprovalRepository.getCheckpointById(checkpointId);

    if (checkpoint?.runId !== runId || !checkpoint.durableExecution) {
      return null;
    }

    const call = checkpoint.toolCalls.find(item => item.providerCallId === providerCallId);

    if (!call || !['succeeded', 'failed', 'skipped'].includes(call.executionStatus)) {
      return null;
    }

    return call;
  }

  async listOwnedToolResults(runId: string, userId: string, options: RunToolResultListOptions = {}): Promise<RunToolResultListPage | null> {
    const run = await this.runs?.getById(runId);

    if (run?.userId !== userId) return null;

    return discoverRunToolResults(this.runApprovalRepository, runId, userId, options);
  }

  getRejectedToolNames(runId: string): Promise<ReadonlySet<string>> {
    return this.runApprovalRepository.getRejectedToolNames(runId);
  }

  requiresApproval(tools?: readonly { name: string }[] | null): boolean {
    const schemas = tools == null
      ? this.toolRegistry.getAllSchemas()
      : this.toolRegistry.getSchemasForReferences(tools.map(tool => tool.name));

    return schemas.some(schema =>
      resolveToolApprovalPolicy(this.configService, this.toolRegistry, schema.name)?.mode === 'always'
    );
  }

  async evaluateToolCall(input: ToolApprovalEvaluationInput): Promise<ToolApprovalEvaluationResult> {
    return this.evaluateToolCallBatch({
      contextScope: input.contextScope,
      subagentBudget: input.subagentBudget,
      subagentCoordination: input.subagentCoordination,
      executionSession: input.executionSession,

      voiceTaskCoordination: input.voiceTaskCoordination,
      runId: input.runId,
      userId: input.userId,
      provider: input.provider,
      baseSnapshotRunId: input.baseSnapshotRunId,
      baseMessageCount: input.baseMessageCount,
      continuationDelta: input.continuationDelta,
      continuationProtection: input.continuationProtection,
      toolCalls: [
        {
          providerCallId: input.toolCallId,
          toolName: input.toolName,
          toolArguments: input.toolArguments,
        },
      ],
    });
  }

  async evaluateToolCallBatch(input: ToolApprovalBatchEvaluationInput): Promise<ToolApprovalEvaluationResult> {
    const durableVoice = input.voiceTaskCoordination === true;
    const durableSubagents = input.subagentCoordination === true || input.subagentBudget === true;
    const session = input.executionSession;

    const snapshot = await this.assertBatchSnapshot(input);
    const calls = input.toolCalls.map(call => call.toolName === 'edit_image'
      ? { ...call, toolArguments: bindImageEditSelection(call.toolArguments, snapshot?.input.imageEditSelection) } : call);

    const policies = calls.map(call =>
      resolveToolApprovalPolicy(this.configService, this.toolRegistry, call.toolName, call.toolArguments, input.contextScope)
    );
    const hasMandatoryCall = policies.some(policy => policy?.mandatory);

    if (!toolApprovalsEnabled(this.configService) && !durableVoice && !durableSubagents && !session && !hasMandatoryCall) {
      return { kind: 'allow' };
    }

    const willCheckpoint = Boolean(session) || durableVoice || durableSubagents
      || policies.some(policy => policy?.mode === 'always');

    const toolCalls = await Promise.all(calls.map(async (toolCall, index): Promise<RunToolCallCheckpoint> => {
      const policy = policies[index];
      const preparedArguments = willCheckpoint
        ? await this.prepareToolArguments(toolCall.toolName, toolCall.toolArguments, input)
        : toolCall.toolArguments;

      const toolArgumentsHash = this.hashToolArguments(preparedArguments);

      const toolArguments = await this.contentMediaService.storeStructuredMedia(preparedArguments, {
        userId: input.userId,
        runId: input.runId,
        scope: `approval/tool-${toolCall.providerCallId}/arguments`,
      }) as RunApprovalJsonValue;

      const approvalRequired = Boolean(policy && policy.mode !== 'allow');
      const approvalCategory = approvalRequired ? policy?.approvalCategory : undefined;

      const displayArguments = approvalRequired
        ? await this.contentMediaService.storeDisplayMedia(
          this.buildDisplayArguments(toolCall.toolName, preparedArguments, input.contextScope),
          {
            userId: input.userId,
            runId: input.runId,
            scope: `approval/tool-${toolCall.providerCallId}/display-arguments`,
            required: false,
          },
        ) as ReturnType<DefaultRunApprovalService["buildDisplayArguments"]>
        : undefined;

      const summary = approvalRequired
        ? this.buildSummary(
          policy as ToolApprovalPolicy,
          toolCall.toolName,
          (displayArguments?.value as RunApprovalJsonValue | undefined) ?? toolArguments,
        )
        : undefined;

      return {
        providerCallId: toolCall.providerCallId,
        toolName: toolCall.toolName,
        toolArguments,
        toolArgumentsHash,
        ...(session ? { toolArgumentsStoredHash: this.hashToolArguments(toolArguments) } : {}),
        approvalRequired,
        ...(preparedArguments !== input.toolCalls[index].toolArguments ? { argumentsPrepared: true as const } : {}),
        approvalStatus: approvalRequired ? 'pending' : 'not_required',
        executionStatus: 'pending',
        summary,
        approvalCategory,
      };
    }));

    const gatedToolCalls: RunApprovalGatedToolCall[] = toolCalls.flatMap((toolCall) => {
      if (!toolCall.approvalRequired) return [];

      const displayArguments = this.buildDisplayArguments(toolCall.toolName, toolCall.toolArguments, input.contextScope);
      return [{
        providerCallId: toolCall.providerCallId,
        toolName: toolCall.toolName,
        toolArgumentsHash: toolCall.toolArgumentsHash,
        summary: toolCall.summary ?? `Approve ${toolCall.toolName}`,
        approvalCategory: toolCall.approvalCategory,
        displayArguments,
        requestedPayloadPreview: displayArguments.value,
      }];
    });

    if (gatedToolCalls.length === 0) {
      if (session) {
        await this.checkpointExecutionBatch(input, toolCalls);
      } else if (durableVoice || durableSubagents) {

        await this.checkpointVoiceBatch(input, toolCalls);
      }

      return { kind: 'allow' };
    }

    const approvalBatchHash = this.hashApprovalBatch(toolCalls);

    if (durableVoice || durableSubagents)
      await this.completeVoiceToolBatch(input.runId, input.executionSession?.authority);

    const existing = await this.getExistingBatchEvaluation(input, approvalBatchHash);

    if (existing)
      return existing;

    const now = new Date();
    const checkpointId = uuidv4();
    const approvalRequestId = uuidv4();
    const summary = this.buildBatchSummary(gatedToolCalls);

    const canonicalContinuation = session ? await this.storeContinuationMedia(input) : undefined;

    const protectedContinuation = this.protectContinuation({
      ...input,
      checkpointId,
      continuationDelta: canonicalContinuation ?? input.continuationDelta,
    });

    const continuationDelta = await this.contentMediaService.storeStructuredMedia(protectedContinuation, {
      userId: input.userId,
      runId: input.runId,
      scope: "approval/continuation",
    }) as RunApprovalJsonValue[];

    const checkpoint: RunApprovalCheckpoint = {
      ...(durableSubagents ? { kind: 'subagent' as const } : {}),
      id: checkpointId,
      runId: input.runId,
      approvalRequestId,
      provider: input.provider,
      status: 'waiting',
      ...(session ? { durableExecution: true, consumedRounds: session.toolRoundBudget.consumed } : {}),
      baseSnapshotRunId: input.baseSnapshotRunId,
      baseMessageCount: input.baseMessageCount,
      continuationDelta,
      toolCalls,
      createdAt: now,
      updatedAt: now,
      consumedAt: null,
    };

    const approvalCategories = this.getApprovalCategories(gatedToolCalls);
    const categoryMetadata = approvalCategories.length > 0 ? { approvalCategories } : null;
    const approvalRequest: RunApprovalRequest = {
      id: approvalRequestId,
      runId: input.runId,
      userId: input.userId,
      checkpointId,
      approvalBatchHash,
      gatedToolCalls,
      status: 'pending',
      summary,
      metadata: hasMandatoryCall
        ? { approvalCategories, mandatoryConfirmation: true }
        : categoryMetadata,
      createdAt: now,
      decidedAt: null,
      decidedByUserId: null,
    };

    await this.runApprovalRepository.createApprovalWithCheckpoint({
      request: approvalRequest, checkpoint, authority: session?.authority,
      ...(canonicalContinuation ? { mediaReferences: canonicalContinuation } : {}),
    });

    return { kind: 'approval_required', approvalRequest, checkpoint };
  }

  private async prepareToolArguments(
    toolName: string,
    args: RunApprovalJsonValue,
    input: ToolApprovalBatchEvaluationInput,
  ): Promise<RunApprovalJsonValue> {
    try {
      // Delegated workers can inherit the parent's context scope, never its private chat authority.
      const runId = input.subagentBudget ? undefined : input.runId;
      return await this.toolRegistry.prepareArguments(toolName, args, input.userId, input.contextScope, runId) as RunApprovalJsonValue;
    } catch (error) {
      if (error instanceof AIExecutionFailure || isOperationCancelledError(error)) throw error;

      throw createAIExecutionFailure('tool_preparation_failed', error);
    }
  }

  private async assertBatchSnapshot(input: ToolApprovalBatchEvaluationInput) {
    const editsImage = input.toolCalls.some(call => call.toolName === 'edit_image' || call.toolName === 'layerize_image');
    if (!editsImage && !input.subagentCoordination && !input.subagentBudget && !input.executionSession && !input.voiceTaskCoordination) return;
    const snapshot = await this.snapshots?.getByRunId(input.runId);
    if (editsImage && snapshot && (snapshot.input.userId !== input.userId || snapshot.input.runId !== input.runId)) {
      throw new RunRecoveryRequiredError();
    }
    if (input.subagentCoordination || input.subagentBudget) {
      if ((!snapshot?.input.subagentCoordination && !snapshot?.input.subagentBudget)
        || snapshot.input.runId !== input.runId || snapshot.input.userId !== input.userId)
        throw new Error('Subagent continuation requires an owned Run snapshot');
    }

    if (input.executionSession) {
      if (!snapshot?.input.execution?.durable || snapshot.input.userId !== input.userId
        || input.executionSession.authority.runId !== input.runId || input.baseMessageCount !== 0) {
        throw new RunRecoveryRequiredError();
      }
    }

    if (input.voiceTaskCoordination === true) {
      if (!snapshot?.input.voice || snapshot.input.runId !== input.runId || snapshot.input.userId !== input.userId)
        throw new Error('Voice continuation requires an owned voice Run snapshot');
    }
    return snapshot;
  }

  private async getExistingBatchEvaluation(
    input: ToolApprovalBatchEvaluationInput,
    approvalBatchHash: string,
  ): Promise<ToolApprovalEvaluationResult | undefined> {
    const existing = await this.runApprovalRepository.findRequestForApprovalBatch({
      runId: input.runId,
      approvalBatchHash,
    });

    if (existing?.status === 'approved') {
      if (input.voiceTaskCoordination === true || input.subagentCoordination || input.subagentBudget || input.executionSession)
        throw new Error('Approved voice tools must resume their original checkpoint');

      return { kind: 'allow' };
    }

    if (existing?.status === 'pending') {
      const checkpoint = await this.runApprovalRepository.getCheckpointById(existing.checkpointId);

      if (checkpoint) {
        return { kind: 'approval_required', approvalRequest: existing, checkpoint };
      }
    }

    return undefined;

  }

  async getPendingApprovalForRun(runId: string): Promise<PendingRunApproval | null> {
    const request = await this.runApprovalRepository.getPendingRequestForRun(runId);

    if (!request) {
      return null;
    }

    const checkpoint = await this.runApprovalRepository.getCheckpointById(request.checkpointId);

    const gatedToolCalls = await Promise.all(request.gatedToolCalls.map(async (toolCall) => ({
      providerCallId: toolCall.providerCallId,
      toolName: toolCall.toolName,
      toolArgumentsHash: toolCall.toolArgumentsHash,
      summary: toolCall.summary,
      approvalCategory: toolCall.approvalCategory,
      displayArguments: await this.resolveApprovalDisplay(toolCall.displayArguments, request.userId),
      requestedPayloadPreview: await this.resolveApprovalValue(toolCall.requestedPayloadPreview, request.userId),
    })));
    const completedToolCalls = checkpoint
      ? await Promise.all(this.buildCompletedToolCalls(checkpoint).map(async (toolCall) => ({
        ...toolCall,
        displayArguments: await this.resolveApprovalDisplay(toolCall.displayArguments, request.userId),
        requestedPayloadPreview: await this.resolveApprovalValue(toolCall.requestedPayloadPreview, request.userId),
        outputPreview: await this.resolveApprovalValue(toolCall.outputPreview, request.userId),
        errorPreview: await this.resolveApprovalValue(toolCall.errorPreview, request.userId),
      })))
      : [];

    return {
      approvalRequestId: request.id,
      checkpointId: request.checkpointId,
      summary: request.summary,
      status: request.status,
      createdAt: request.createdAt.toISOString(),
      gatedToolCalls,
      completedToolCalls,
    };
  }

  async canResumeChildApproval(checkpoint: RunApprovalCheckpoint, userId: string): Promise<boolean> {
    if (!checkpoint.approvalRequestId) return false;
    const request = await this.runApprovalRepository.getRequestById(checkpoint.approvalRequestId);
    if (request?.runId !== checkpoint.runId || request.userId !== userId
      || request.checkpointId !== checkpoint.id || (request.status !== 'approved' && request.status !== 'rejected')) return false;
    if ((checkpoint.status === 'approved' || checkpoint.status === 'rejected') && request.status !== checkpoint.status)
      return false;
    return isApprovalDispatchReady(request, true);
  }

  async getActiveCheckpointForRun(runId: string, recoverSubagent?: true, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint | null> {
    const active = await this.runApprovalRepository.getActiveCheckpointForRun(runId);
    if (!recoverSubagent)
      return active;

    const snapshot = await this.snapshots?.getByRunId(runId);
    if (snapshot?.input.runId !== runId || (!snapshot.input.subagentCoordination && !snapshot.input.subagentBudget))
      return active;
    if (active)
      return this.recoverInterruptedCoordination(active, authority);

    const previous = await this.runApprovalRepository.getLatestCheckpointForRun(runId);
    if (!previous?.continuationDelta.length
      || !['subagent', 'subagent_join'].includes(previous.kind ?? ''))
      return null;

    return this.runApprovalRepository.updateCheckpoint({ ...previous, status: 'context_wait', consumedAt: null, updatedAt: new Date() }, authority);
  }

  private async recoverInterruptedCoordination(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    if (checkpoint.kind !== 'subagent' || checkpoint.approvalRequestId !== null
      || !['executing', 'context_wait'].includes(checkpoint.status))
      return checkpoint;
    // Wait receipts and stable update event IDs make these two operations safe to recover.
    // Never reset arbitrary tools or a stop operation that could now target a different child Run.
    const replayable = checkpoint.toolCalls.filter(call => call.executionStatus === 'executing'
      && !call.approvalRequired && call.approvalStatus === 'not_required'
      && ['subagent_wait', 'subagent_update'].includes(call.toolName));
    if (!replayable.length) return checkpoint;
    await this.runApprovalRepository.deferCheckpointToolCalls(checkpoint.id, replayable.map(call => call.providerCallId), ...(authority ? [authority] as const : []));
    const recovered = await this.runApprovalRepository.getCheckpointById(checkpoint.id);
    if (!recovered) throw new Error('Subagent continuation is unavailable');
    return recovered;
  }

  async approve(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<RunApprovalDecision> {
    return this.decide(runId, approvalRequestId, userId, 'approved', audit);
  }

  async reject(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<RunApprovalDecision> {
    return this.decide(runId, approvalRequestId, userId, 'rejected', audit);
  }

  async claimCheckpointToolCallsForExecution(
    checkpointId: string,
    providerCallIds: string[], authority?: RunExecutionAuthority, signal?: AbortSignal,
  ): Promise<RunToolCallCheckpoint[]> {
    if (providerCallIds.length === 0) {
      return [];
    }

    const claimed = await measureLatency(this.loggerService, 'run.approval.claimExecutions', { toolCount: providerCallIds.length },
      () => this.claimPreparedTools(checkpointId, providerCallIds, authority, signal));

    const lifecycle = this.invocationLifecycle;
    if (claimed.length > 0 && lifecycle) {
      try {
        const checkpoint = await this.runApprovalRepository.getCheckpointById(checkpointId);

        if (!checkpoint)
          throw new Error('Approval checkpoint not found');

        await measureLatency(this.loggerService, 'run.approval.publishExecuting', { runId: checkpoint.runId },
          () => lifecycle.publish(checkpoint.runId, claimed.map(call => call.providerCallId), 'executing'));
      } catch (error) {
        if (!authority) {
          await this.recordClaimsNotStarted(checkpointId, claimed);
        }

        throw error;
      }
    }

    return claimed;
  }

  private async claimPreparedTools(checkpointId: string, ids: string[], authority?: RunExecutionAuthority, signal?: AbortSignal) {
    for (;;) {
      signal?.throwIfAborted();
      try {
        return await this.runApprovalRepository.claimCheckpointToolCallsForExecution(checkpointId, ids, authority);
      } catch (error) {
        if (!(error instanceof WorkspaceToolPreparationPending)) throw error;
        // Every recheck revalidates the original approval, Run lease and cancellation under lock.
        await delay(2_000, undefined, { signal });
      }
    }
  }

  private async checkpointExecutionBatch(input: ToolApprovalBatchEvaluationInput, toolCalls: RunToolCallCheckpoint[]): Promise<void> {
    const session = input.executionSession;

    if (!session) throw new RunRecoveryRequiredError();

    const id = uuidv4();
    const canonicalContinuation = await this.storeContinuationMedia(input);
    const continuationDelta = this.protectContinuation({ ...input, checkpointId: id, continuationDelta: canonicalContinuation });

    await this.runApprovalRepository.createExecutionCheckpoint({
      id, runId: input.runId, kind: input.subagentCoordination || input.subagentBudget ? 'subagent' : 'execution', durableExecution: true,
      consumedRounds: session.toolRoundBudget.consumed, approvalRequestId: null,
      provider: input.provider, status: 'executing', baseSnapshotRunId: input.runId,
      baseMessageCount: 0, continuationDelta, toolCalls, createdAt: new Date(), updatedAt: new Date(),
    }, session.authority, canonicalContinuation);
  }

  private async storeContinuationMedia(input: ToolApprovalBatchEvaluationInput): Promise<RunApprovalJsonValue[]> {
    return await this.contentMediaService.storeStructuredMedia(input.continuationDelta, {
      userId: input.userId, runId: input.runId, scope: 'execution/continuation', listed: false,
    }) as RunApprovalJsonValue[];
  }

  private async checkpointVoiceBatch(
    input: ToolApprovalBatchEvaluationInput,
    toolCalls: RunToolCallCheckpoint[]
  ): Promise<void> {
    await this.completeVoiceToolBatch(input.runId, input.executionSession?.authority);

    const id = uuidv4();
    const continuation = this.protectContinuation({ ...input, checkpointId: id });
    const continuationDelta = await this.contentMediaService.storeStructuredMedia(continuation,
      { userId: input.userId, runId: input.runId, scope: 'voice-context/continuation' }) as RunApprovalJsonValue[];

    await this.runApprovalRepository.createVoiceContextCheckpoint({
      id,
      runId: input.runId,
      kind: input.subagentCoordination || input.subagentBudget ? 'subagent' : 'voice_context',
      approvalRequestId: null,
      provider: input.provider,
      status: 'executing',
      baseSnapshotRunId: input.baseSnapshotRunId,
      baseMessageCount: input.baseMessageCount,
      continuationDelta,
      toolCalls,
      createdAt: new Date(),
      updatedAt: new Date()
    }, input.executionSession?.authority);
  }

  async completeVoiceToolBatch(runId: string, authority?: RunExecutionAuthority): Promise<void> {
    const previous = await this.runApprovalRepository.getActiveCheckpointForRun(runId);

    if (previous) {
      if ((!['voice_context', 'subagent', 'subagent_join', 'execution'].includes(previous.kind ?? '')
        && !this.isCompletedDurableApproval(previous))
        || previous.toolCalls.some(call => !['succeeded', 'failed', 'skipped'].includes(call.executionStatus)))
        throw new Error('Resume the pending voice tool batch before starting another');

      await this.markCheckpointConsumed(previous.id, authority);
    }
  }

  private isCompletedDurableApproval(checkpoint: RunApprovalCheckpoint): boolean {
    if ((checkpoint.kind != null && checkpoint.kind !== 'approval') || !checkpoint.durableExecution
      || checkpoint.status !== 'executing' || !checkpoint.approvalRequestId?.trim())
      return false;

    const gatedCalls = checkpoint.toolCalls.filter(call => call.approvalRequired);

    // Durable persistence retains the last complete approval boundary until its successor is saved.
    return gatedCalls.length > 0 && gatedCalls.every(call => ['approved', 'rejected'].includes(call.approvalStatus));
  }

  deferCheckpointToolCalls(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority): Promise<void> {
    return this.runApprovalRepository.deferCheckpointToolCalls(checkpointId, providerCallIds, authority);
  }

  async suspendForVoiceContext(runId: string, authority?: RunExecutionAuthority, boundary?: 'before_first_tool'): Promise<RunApprovalCheckpoint> {
    const snapshot = await this.snapshots?.getByRunId(runId);
    const checkpoint = await this.runApprovalRepository.getActiveCheckpointForRun(runId);

    if (boundary === 'before_first_tool' && snapshot?.input.voice && snapshot.input.firstToolProposal && !checkpoint) {
      const now = new Date();
      const admission: RunApprovalCheckpoint = {
        id: uuidv4(), runId, kind: 'voice_context', provider: VOICE_ADMISSION_PROVIDER, status: 'context_wait',
        approvalRequestId: null, baseSnapshotRunId: runId, baseMessageCount: snapshot.input.trimmedMessageHistory.length,
        durableExecution: snapshot.input.execution?.durable, continuationDelta: [], toolCalls: [], createdAt: now, updatedAt: now
      };
      await this.runApprovalRepository.createVoiceContextCheckpoint(admission, authority);

      return admission;
    }

    if (!snapshot?.input.voice || !checkpoint)
      throw new Error('Voice suspension requires a durable continuation');

    return this.runApprovalRepository.suspendCheckpointForVoiceContext(checkpoint.id, authority);
  }

  async suspendForSubagents(runId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    const snapshot = await this.snapshots?.getByRunId(runId);
    const checkpoint = await this.runApprovalRepository.getActiveCheckpointForRun(runId);

    if (!snapshot?.input.subagentCoordination || !checkpoint)
      throw new Error('Subagent suspension requires a durable continuation');

    return this.runApprovalRepository.suspendCheckpointForVoiceContext(checkpoint.id, authority);
  }

  async suspendForSubagentJoin(runId: string, proposedCompletion?: Message<MessageContentInput>, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    const snapshot = await this.snapshots?.getByRunId(runId);
    const checkpoint = await this.runApprovalRepository.getLatestCheckpointForRun(runId);
    if (!snapshot?.input.subagentCoordination)
      throw new Error('Subagent join requires an admitted parent Run');

    if (!checkpoint && proposedCompletion) {
      const continuationDelta = await this.contentMediaService.storeStructuredMedia(
        encodeSubagentCompletion(proposedCompletion),
        { userId: snapshot.input.userId, runId, scope: 'subagent-join/completion' },
      ) as RunApprovalJsonValue[];
      const now = new Date();
      const completion: RunApprovalCheckpoint = {
        id: uuidv4(), runId, kind: 'subagent_join', approvalRequestId: null,
        provider: SUBAGENT_COMPLETION_PROVIDER, status: 'context_wait',
        baseSnapshotRunId: runId, baseMessageCount: snapshot.input.trimmedMessageHistory.length,
        continuationDelta, toolCalls: [], createdAt: now, updatedAt: now,
      };
      await this.runApprovalRepository.createVoiceContextCheckpoint(completion, ...(authority ? [authority] as const : []));
      return completion;
    }

    if (!checkpoint?.continuationDelta.length
      || checkpoint.toolCalls.some(call => !['succeeded', 'failed', 'skipped'].includes(call.executionStatus)))
      throw new Error('Subagent join requires a completed durable tool batch');

    // A new finalization boundary observes newly admitted work. An earlier join's
    // delivery envelope must not replay its old child IDs as the current outcome.
    const previousJoin = readSubagentJoinObservation(checkpoint.continuationDelta);
    const continuationDelta = checkpoint.provider === SUBAGENT_COMPLETION_PROVIDER && proposedCompletion
      ? await this.contentMediaService.storeStructuredMedia(encodeSubagentCompletion(proposedCompletion),
        { userId: snapshot.input.userId, runId, scope: 'subagent-join/completion' }) as RunApprovalJsonValue[]
      : previousJoin?.continuation ?? checkpoint.continuationDelta;

    return this.runApprovalRepository.updateCheckpoint({
      ...checkpoint, kind: 'subagent_join', status: 'context_wait', continuationDelta, updatedAt: new Date(), consumedAt: null,
    }, authority);
  }

  async recordSubagentJoinObservation(checkpointId: string, observation: string, childRunIds: readonly string[], authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    const checkpoint = await this.runApprovalRepository.getCheckpointById(checkpointId);
    if (checkpoint?.kind !== 'subagent_join' || checkpoint.status !== 'context_wait')
      throw new Error('Subagent join is not ready');

    return this.runApprovalRepository.updateCheckpoint({
      ...checkpoint,
      continuationDelta: encodeSubagentJoinObservation({ continuation: checkpoint.continuationDelta, observation, childRunIds: [...childRunIds] }),
      updatedAt: new Date(),
    }, authority);
  }

  private async recordClaimsNotStarted(checkpointId: string, claimed: readonly RunToolCallCheckpoint[]): Promise<void> {
    // Only returned claims belong to this handoff. Never settle an uncertain claim or reset it for retry.
    const results: RunToolCallExecutionResult[] = claimed.map(call => ({
      providerCallId: call.providerCallId,
      executionStatus: 'failed',
      output: {
        ok: false,
        error: {
          code: 'tool_execution_not_started',
          message: 'The tool was not executed because its start state could not be persisted.',
          retryable: false,
          outcome: 'not_executed',
        }
      },
      error: 'tool_execution_not_started',
    }));
    let checkpoint: RunApprovalCheckpoint;

    try {
      // The fixed result contains no raw exception, credentials, or media requiring storage conversion.
      checkpoint = await this.runApprovalRepository.recordCheckpointToolCallResults(checkpointId, results);
    } catch {
      this.loggerService?.warn('[RunApproval] Could not persist the known-not-started outcome', {
        checkpointId,
        toolCallCount: claimed.length,
        code: 'tool_start_failure_settlement_unavailable',
      });

      return;
    }
    try {
      await this.invocationLifecycle?.publishCheckpointResults(checkpoint, claimed.map(call => call.providerCallId));
    } catch {
      this.loggerService?.warn('[RunApproval] Tool failure is durable in the checkpoint; display recovery is required', {
        checkpointId,
        toolCallCount: claimed.length,
        code: 'tool_start_failure_display_unavailable',
      });
    }
  }

  async recordCheckpointToolCallResults(
    checkpointId: string,
    results: RunToolCallExecutionResult[], authority?: RunExecutionAuthority
  ): Promise<RunApprovalCheckpoint> {
    const checkpoint = await this.runApprovalRepository.getCheckpointById(checkpointId);

    if (!checkpoint) {
      throw new Error('Approval checkpoint not found');
    }

    if (checkpoint.status === 'consumed') {
      throw new Error('Approval checkpoint has already been consumed');
    }

    const validCallIds = new Set(checkpoint.toolCalls.map((toolCall) => toolCall.providerCallId));
    const acceptedResults: RunToolCallExecutionResult[] = [];

    for (const result of results) {
      if (!validCallIds.has(result.providerCallId)) {
        continue;
      }

      const toolCall = checkpoint.toolCalls.find((call) => call.providerCallId === result.providerCallId);

      if (!toolCall) {
        continue;
      }

      if (toolCall.executionStatus !== 'pending' && toolCall.executionStatus !== 'executing') {
        const existingOutput = toolCall.output === undefined ? undefined : this.stableStringify(toolCall.output);
        const incomingOutput = result.output === undefined ? undefined : this.stableStringify(result.output);
        const existingError = toolCall.error === undefined ? undefined : this.stableStringify(toolCall.error);
        const incomingError = result.error === undefined ? undefined : this.stableStringify(result.error);

        if (
          toolCall.executionStatus !== result.executionStatus ||
          existingOutput !== incomingOutput ||
          existingError !== incomingError
        ) {
          throw new Error(`Approval checkpoint tool call ${result.providerCallId} already has terminal output`);
        }

        continue;
      }

      acceptedResults.push(result);
    }

    if (acceptedResults.length === 0) {
      await this.invocationLifecycle?.publishCheckpointResults(checkpoint, results
        .filter(result => validCallIds.has(result.providerCallId)).map(result => result.providerCallId));
      return checkpoint;
    }

    const request = checkpoint.approvalRequestId ? await this.runApprovalRepository.getRequestById(checkpoint.approvalRequestId) : null;
    const userId = request?.userId ?? (['voice_context', 'subagent', 'subagent_join'].includes(checkpoint.kind ?? '') || checkpoint.durableExecution

      ? (await this.snapshots?.getByRunId(checkpoint.runId))?.input.userId : undefined);

    if (!userId) {
      throw new Error('Approval request not found');
    }

    const storedResults = await Promise.all(acceptedResults.map(async (result) => ({
      providerCallId: result.providerCallId,
      executionStatus: result.executionStatus,
      ...(result.output === undefined ? {} : {
        output: await this.contentMediaService.storeStructuredMedia(result.output, {
          userId,
          runId: checkpoint.runId,
          scope: `approval/tool-${result.providerCallId}/output`,
        }) as RunApprovalJsonValue,
      }),
      ...(result.error === undefined ? {} : {
        error: await this.contentMediaService.storeStructuredMedia(result.error, {
          userId,
          runId: checkpoint.runId,
          scope: `approval/tool-${result.providerCallId}/error`,
        }) as RunApprovalJsonValue,
      }),
    })));

    const stored = await this.runApprovalRepository.recordCheckpointToolCallResults(checkpointId, storedResults, authority);
    // Settlement is durable before display publication. A publication failure must
    // stop continuation, while an identical settlement can repair that event only.
    await this.invocationLifecycle?.publishCheckpointResults(stored, storedResults.map(result => result.providerCallId));
    return stored;
  }

  async markCheckpointExecuting(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    const checkpoint = await this.runApprovalRepository.markCheckpointExecuting(checkpointId, authority);

    if (!checkpoint) {
      throw new Error('Approval checkpoint is not ready to resume');
    }

    return checkpoint;
  }

  async markCheckpointConsumed(checkpointId: string, authority?: RunExecutionAuthority): Promise<RunApprovalCheckpoint> {
    const current = await this.runApprovalRepository.getCheckpointById(checkpointId);
    const retain = current && ['subagent', 'subagent_join'].includes(current.kind ?? '');
    const checkpoint = retain
      ? await this.runApprovalRepository.markCheckpointConsumedAndClearContinuation(checkpointId, authority, true)
      : await this.runApprovalRepository.markCheckpointConsumedAndClearContinuation(checkpointId, authority);

    if (!checkpoint) {
      throw new Error('Approval checkpoint could not be consumed');
    }

    if (checkpoint.durableExecution) {
      // Stored-result resume does not execute or record the calls again. Repair
      // its public events at this fenced complete boundary before another round.
      await this.invocationLifecycle?.publishCheckpointResults(checkpoint, checkpoint.toolCalls
        .filter(call => ['succeeded', 'failed', 'skipped'].includes(call.executionStatus))
        .map(call => call.providerCallId));
    }

    return checkpoint;
  }

  hashToolArguments(toolArguments: RunApprovalJsonValue): string {
    return createHash('sha256')
      .update(this.stableStringify(toolArguments))
      .digest('hex');
  }

  private async decide(
    runId: string,
    approvalRequestId: string,
    userId: string,
    status: 'approved' | 'rejected',
    audit?: RunApprovalDecisionAuditInput,
  ): Promise<RunApprovalDecision> {
    const request = await this.runApprovalRepository.getRequestById(approvalRequestId);

    if (!request || request.runId !== runId || request.userId !== userId) {
      throw new Error('Approval request not found');
    }

    if (request.status !== 'pending') {
      throw new Error(`Approval request is already ${request.status}`);
    }

    if (status === 'approved' && audit?.clientClass === 'gaia-code-session' && request.metadata?.mandatoryConfirmation) {
      throw new Error('This action requires a human decision');
    }

    const checkpoint = await this.runApprovalRepository.getCheckpointById(request.checkpointId);

    if (!checkpoint) {
      throw new Error('Approval checkpoint not found');
    }

    const decidedAt = new Date();
    const decisionAudit = this.buildDecisionAudit({
      request,
      checkpoint,
      status,
      userId,
      decidedAt,
      audit,
    });

    const decided = await this.runApprovalRepository.markRequestDecided({
      decisionEventId: uuidv4(),
      ...(audit?.voiceChildAuthority ? { voiceChildAuthority: audit.voiceChildAuthority } : {}),
      approvalRequestId,
      status,
      decidedByUserId: userId,
      decidedAt,
      decisionAudit,
    });

    if (!decided) {
      throw new Error('Approval request could not be updated');
    }

    return decided;
  }

  private buildDecisionAudit(params: {
    request: RunApprovalRequest;
    checkpoint: RunApprovalCheckpoint;
    status: 'approved' | 'rejected';
    userId: string;
    decidedAt: Date;
    audit?: RunApprovalDecisionAuditInput;
  }): RunApprovalDecisionAuditMetadata {
    const terminalCompletedCalls = params.checkpoint.toolCalls.filter((toolCall): toolCall is RunToolCallCheckpoint & { executionStatus: 'succeeded' | 'failed' | 'skipped' } => (
      !toolCall.approvalRequired && (
        toolCall.executionStatus === 'succeeded' ||
        toolCall.executionStatus === 'failed' ||
        toolCall.executionStatus === 'skipped'
      )
    ));

    const approvalCategories = this.getApprovalCategories(params.request.gatedToolCalls);

    return {
      decision: params.status,
      decidedByUserId: params.userId,
      decidedAt: params.decidedAt.toISOString(),
      source: params.audit?.source ?? 'http',
      clientClass: params.audit?.clientClass,
      userAgentHash: params.audit?.userAgentHash ?? null,
      ipHash: params.audit?.ipHash ?? null,
      gatedToolCalls: params.request.gatedToolCalls.map((toolCall) => ({
        providerCallId: toolCall.providerCallId,
        toolName: toolCall.toolName,
        toolArgumentsHash: toolCall.toolArgumentsHash,
        approvalCategory: toolCall.approvalCategory,
      })),
      completedToolCallsAtDecision: terminalCompletedCalls.map((toolCall) => ({
        providerCallId: toolCall.providerCallId,
        toolName: toolCall.toolName,
        executionStatus: toolCall.executionStatus,
        outputHash: toolCall.output === undefined ? undefined : this.hashJsonValue(toolCall.output),
        errorHash: toolCall.error === undefined ? undefined : this.hashJsonValue(toolCall.error),
      })),
      ...(approvalCategories.length > 0 ? { approvalCategories } : {}),
    };
  }

  private getApprovalCategories(toolCalls: Array<{ approvalCategory?: string }>): string[] {
    return Array.from(new Set(toolCalls.flatMap((toolCall) => (
      toolCall.approvalCategory ? [toolCall.approvalCategory] : []
    ))));
  }

  private hashJsonValue(value: RunApprovalJsonValue): string {
    return createHash('sha256')
      .update(this.stableStringify(value))
      .digest('hex');
  }

  private buildDisplayArguments(toolName: string, toolArguments: RunApprovalJsonValue, scope?: ContextScope) {
    const policy = this.toolRegistry.getApprovalPolicyForFunction(toolName);

    if (policy?.preview === 'exact' && (policy.mandatory || policy.mandatoryWhen?.(toolArguments, scope))) {
      return { value: structuredClone(toolArguments), redactions: [], collapsed: [] };
    }

    return this.toolArgumentDisplayService.buildDisplayArguments({
      rawArguments: toolArguments,
      displayPolicy: this.toolRegistry.getArgumentDisplayPolicyForFunction(toolName),
    });
  }

  async cancelActiveCheckpoint(runId: string, authority?: RunExecutionAuthority): Promise<void> {
    if (authority) await this.runApprovalRepository.cancelActiveCheckpointAndClearContinuation(runId, authority);
    else await this.runApprovalRepository.cancelActiveCheckpointAndClearContinuation(runId);

    if (!this.invocationLifecycle)
      return;

    const checkpoints = await this.runApprovalRepository.getToolCallCheckpointsForRun(runId);

    for (const checkpoint of checkpoints) {
      const cancelled = checkpoint.toolCalls.filter(isCancelledToolCall).map(call => call.providerCallId);

      if (cancelled.length)
        await this.invocationLifecycle.publishCheckpointResults(checkpoint, cancelled);
    }
  }

  private protectContinuation(input: ToolApprovalBatchEvaluationInput & {
    checkpointId: string;
    continuationDelta: RunApprovalJsonValue[];
  }): RunApprovalJsonValue[] {
    const externalProvider = input.provider.startsWith("external:");

    if (input.provider !== "anthropic_messages" && !externalProvider) {
      if (input.continuationProtection) {
        return this.protectWithConfiguredProtector(input);
      }

      return input.continuationDelta;
    }
    if (!input.continuationProtection || !this.continuationProtector) {
      throw new Error("Protected approval continuation is unavailable.");
    }

    return this.protectWithConfiguredProtector(input);
  }

  private protectWithConfiguredProtector(input: ToolApprovalBatchEvaluationInput & {
    checkpointId: string;
    continuationDelta: RunApprovalJsonValue[];
  }): RunApprovalJsonValue[] {
    if (!input.continuationProtection || !this.continuationProtector) {
      throw new Error("Protected approval continuation is unavailable.");
    }

    return this.continuationProtector.protect({
      checkpointId: input.checkpointId,
      runId: input.runId,
      provider: input.provider,
      binding: input.continuationProtection,
      continuationDelta: input.continuationDelta,
    });
  }

  private async resolveApprovalDisplay(
    display: ReturnType<DefaultRunApprovalService["buildDisplayArguments"]> | undefined,
    userId?: string,
  ): Promise<ReturnType<DefaultRunApprovalService["buildDisplayArguments"]> | undefined> {
    return await this.contentMediaService.resolveDisplayMedia(display, 'delivery', userId) as
      ReturnType<DefaultRunApprovalService["buildDisplayArguments"]> | undefined;
  }

  private async resolveApprovalValue(value: RunApprovalJsonValue | undefined, userId?: string): Promise<RunApprovalJsonValue | undefined> {
    if (value === undefined)
      return undefined;

    return await this.contentMediaService.resolveStructuredMedia(value, "delivery", userId) as RunApprovalJsonValue;
  }

  private buildSummary(policy: ToolApprovalPolicy, toolName: string, toolArguments: RunApprovalJsonValue): string {
    if (policy.summary?.trim()) {
      return policy.summary;
    }

    return `Approve ${toolName} with arguments ${this.stableStringify(toolArguments)}`;
  }

  private buildBatchSummary(gatedToolCalls: RunApprovalGatedToolCall[]): string {
    if (gatedToolCalls.length === 1) {
      return gatedToolCalls[0].summary;
    }

    return `Approve ${gatedToolCalls.length} tool actions`;
  }

  buildCompletedToolCalls(checkpoint: RunApprovalCheckpoint): RunApprovalCompletedToolCall[] {
    return checkpoint.toolCalls
      .filter((toolCall) => !toolCall.approvalRequired)
      .filter((toolCall): toolCall is RunToolCallCheckpoint & { executionStatus: 'succeeded' | 'failed' | 'skipped' } => (
        toolCall.executionStatus === 'succeeded' ||
        toolCall.executionStatus === 'failed' ||
        toolCall.executionStatus === 'skipped'
      ))
      .map((toolCall) => {
        const displayArguments = this.buildDisplayArguments(toolCall.toolName, toolCall.toolArguments);
        const projection = projectWorkspaceGuiToolResult(toolCall.toolName, {
          providerCallId: toolCall.providerCallId,
          executionStatus: toolCall.executionStatus,
          output: toolCall.output,
          error: toolCall.error,
        });

        return {
          providerCallId: toolCall.providerCallId,
          toolName: toolCall.toolName,
          executionStatus: toolCall.executionStatus,
          displayArguments,
          requestedPayloadPreview: displayArguments.value,
          outputPreview: projection.result.output,
          errorPreview: projection.result.error,
        };
      });
  }

  private hashApprovalBatch(toolCalls: RunToolCallCheckpoint[]): string {
    return createHash('sha256')
      .update(this.stableStringify(toolCalls.map((toolCall) => ({
        providerCallId: toolCall.providerCallId,
        toolName: toolCall.toolName,
        toolArgumentsHash: toolCall.toolArgumentsHash,
        approvalRequired: toolCall.approvalRequired,
      }))))
      .digest('hex');
  }

  private stableStringify(value: RunApprovalJsonValue): string {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.stableStringify(item)).join(',')}]`;
    }

    const record = value as Record<string, RunApprovalJsonValue>;

    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${this.stableStringify(record[key])}`).join(',')}}`;
  }
}
