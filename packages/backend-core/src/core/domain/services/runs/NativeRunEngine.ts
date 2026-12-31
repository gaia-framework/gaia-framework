import type { RunTraceContext } from '../../ports/services/runs/RunTraceContext.js';
import { recordTelemetry } from '../../ports/metrics/recordTelemetry.js';
import type { ContextScopeResolver } from '../../ports/services/ContextScopeResolver.js';
import { restoreMemoryRange, type RunMemoryContext } from '../../ports/services/RunMemoryContext.js';
import { scheduleRunDeadline } from './RunDeadline.js';
import { requiresWorkflowRestoreHold } from './WorkflowRunLineage.js';
import type { RunExecutionInputBoundary, RunExecutionSession, RunExecutionSessionFactory } from './RunExecutionSession.js';
import { RunRecoveryRequiredError } from '../../errors/RunRecoveryRequiredError.js';
import { runRecoveryExplanation } from '../../errors/RunRecoveryExplanation.js';
import { RunContextManagementError } from '../../errors/RunContextManagementError.js';
import { RunExecutionLeaseLostError } from '../../errors/RunExecutionLeaseLostError.js';
import type { RunExecutionAuthority } from '../../models/runs/RunExecutionSettings.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import { WorkspaceLifecycleBusyError } from '../../../../shared/domain/errors/WorkspaceLifecycleBusyError.js';
import { measureLatency } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject, injectable, optional } from "inversify";
import { overlayLiveRunRecovery } from './OverlayLiveRunRecovery.js';
import { VoiceContextSuspended } from '../../errors/VoiceContextSuspended.js';
import { SubagentWaitSuspended } from '../../errors/SubagentWaitSuspended.js';
import type { SubagentCompletion } from '../../models/subagents/Subagent.js';
import { isOperationCancelledError } from '../../errors/OperationCancelledError.js';
import type { SubagentRunCoordinator } from '../../ports/services/runs/SubagentRunCoordinator.js';
import { VOICE_ADMISSION_PROVIDER, type RunApprovalCheckpoint } from '../../models/runs/RunApproval.js';
import {
  readSubagentCompletion,
  readSubagentJoinObservation,
  subagentJoinInputBoundary,
  SUBAGENT_COMPLETION_PROVIDER,
  teamDecisionNotice,
} from './SubagentJoinContinuation.js';
import type { VoiceRunGuard } from '../../ports/services/runs/VoiceRunGuard.js';
import { mergeToolInvocationContent } from '../../models/tools/ToolInvocationStatusPolicy.js';
import { toToolInvocationContentItem } from '../../models/tools/ToolInvocation.js';
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { ConfigService } from "@gaia-framework/config";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ContentItem, IntermediateTextContentItem, Message, MessageContentInput } from "../../models/messages/Message.js";
import {
  mergeAssistantDisplayContentPrefix,
  upsertAssistantDisplayContentItems,
  withGaiaTextContentItemIds,
} from "../../models/messages/ContentItemGuards.js";
import type { Conversation } from "../../models/conversation/Conversation.js";
import { Run, RunStatus } from "../../models/runs/Run.js";
import { RunEvent } from "../../models/runs/RunEvent.js";
import { MetricsService } from "../../ports/metrics/MetricsService.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { MessageRepository } from "../../ports/repositories/conversations/MessageRepository.js";
import { ToolInvocationRepository } from "../../ports/repositories/tools/ToolInvocationRepository.js";
import { latestRunEventSequence, type RunEventRepository } from "../../ports/repositories/runs/RunEventRepository.js";
import { RunRepository } from "../../ports/repositories/runs/RunRepository.js";
import type { RunExecutionSnapshotRepository } from '../../ports/repositories/runs/RunExecutionSnapshotRepository.js';
import { LLMExecutionService } from "../chat/LLMExecutionService.js";
import { RunCancellationBus } from "./RunCancellationBus.js";
import { RunEventBus } from "./RunEventBus.js";
import { RunEventSequenceGenerator } from "./RunEventSequenceGenerator.js";
import { RunEngine, StartRunInput, type RunCancellationResult } from "./RunEngine.js";
import { ScheduledTaskRunLifecycleService } from "../../ports/services/scheduling/ScheduledTaskRunLifecycleService.js";
import { RunRecoverySnapshotService } from "./RunRecoverySnapshotService.js";
import { RunRecoveryProjectionService } from "./RunRecoveryProjectionService.js";
import { ConversationActivityService } from "../conversations/ConversationActivityService.js";
import { RunEventTimingTracker } from "./RunEventTimingTracker.js";
import { RunLiveEventBuffer } from "./RunLiveEventBuffer.js";
import { RunApprovalService } from "./RunApprovalService.js";
import {
  getRunStreamTerminalOutcome,
  NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  RunStreamObservabilityRecorder,
} from "./RunStreamObservabilityRecorder.js";
import { SharedTypes } from '../../../../shared/di/types.js';
import type { ConversationResponseNotificationService } from '../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import type { ToolApprovalNotificationService } from '../../../../shared/application/services/notifications/ToolApprovalNotificationService.js';
import { classifyAIExecutionFailure, classifyStoredAIExecutionFailure, type AIExecutionFailure } from "../../errors/AIExecutionFailure.js";
import type { VoiceToolOperationRepository } from '../../ports/repositories/voice/VoiceToolOperationRepository.js';
import type { ContentMediaService } from "../../ports/services/media/ContentMediaService.js";
import type { ConversationContextService } from "../chat/ConversationContextService.js";
import type { LLMExecutionRequest } from "../../params/chat/LLMExecutionRequest.js";
import type { RunArtifactAttachmentProvider } from '../../../../shared/application/services/runs/RunArtifactAttachmentProvider.js';
import type { WebRetrievalService } from '../../ports/services/WebRetrievalService.js';

interface PendingDurableRunEventAppend {
  event: RunEvent;
  run?: Run;
  livePublishedAt?: number;
}

@injectable()
export class NativeRunEngine implements RunEngine {
  private static readonly RESULT_MESSAGE_NAMESPACE =
    "10b955f3-f169-4db4-8ec1-0c7f790c3ae6";
  private static readonly DEFAULT_CANCELLATION_FORCE_FINALIZE_AFTER_MS = 2_000;
  private static readonly MAX_DURABLE_APPEND_BATCH_SIZE = 100;
  private readonly projectionUpdateChains = new Map<string, Promise<void>>();
  private readonly durableAppendQueues = new Map<string, PendingDurableRunEventAppend[]>();
  private readonly durableAppendChains = new Map<string, Promise<void>>();
  private readonly durableAppendFailures = new Map<string, unknown>();
  private readonly cancellationFinalizerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly cancellationRequestPublications = new Map<string, Promise<void>>();

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.RunRepository) private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunEventRepository) private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.LLMExecutionService) private readonly llmExecutionService: LLMExecutionService,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.ConversationContextService) private readonly conversationContextService: ConversationContextService,
    @inject(CoreTypes.RunCancellationBus) private readonly runCancellationBus: RunCancellationBus,
    @inject(CoreTypes.RunEventBus) private readonly runEventBus: RunEventBus,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunEventSequenceGenerator) private readonly runEventSequenceGenerator: RunEventSequenceGenerator,
    @inject(CoreTypes.ScheduledTaskRunLifecycleService)
    private readonly scheduledTaskRunLifecycleService: ScheduledTaskRunLifecycleService,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.RunRecoverySnapshotService)
    private readonly runRecoverySnapshotService: RunRecoverySnapshotService,
    @inject(CoreTypes.RunRecoveryProjectionService)
    private readonly runRecoveryProjectionService: RunRecoveryProjectionService,
    @inject(CoreTypes.RunEventTimingTracker)
    private readonly runEventTimingTracker: RunEventTimingTracker,
    @inject(CoreTypes.RunLiveEventBuffer)
    private readonly runLiveEventBuffer: RunLiveEventBuffer,
    @inject(SharedTypes.ConversationResponseNotificationService)
    private readonly conversationResponseNotificationService: ConversationResponseNotificationService,
    @inject(SharedTypes.ToolApprovalNotificationService)
    private readonly toolApprovalNotificationService: ToolApprovalNotificationService,
    @inject(CoreTypes.ToolInvocationRepository)
    private readonly toolInvocationRepository: ToolInvocationRepository,
    @inject(SharedTypes.RunArtifactAttachmentProvider)
    private readonly runArtifactAttachmentProvider: RunArtifactAttachmentProvider,
    @inject(CoreTypes.RunApprovalService)
    private readonly runApprovalService?: RunApprovalService,
    @inject(CoreTypes.RunStreamObservabilityRecorder)
    private readonly streamObservabilityRecorder: RunStreamObservabilityRecorder = NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
    @inject(CoreTypes.RunExecutionSnapshotRepository) @optional()
    private readonly executionSnapshots?: RunExecutionSnapshotRepository,
    @inject(CoreTypes.VoiceToolOperationRepository) @optional()
    private readonly voiceOperations?: VoiceToolOperationRepository,
    @inject(CoreTypes.VoiceRunGuard) @optional() private readonly voiceGuard?: VoiceRunGuard,
    @inject(CoreTypes.SubagentRunCoordinator) @optional() private readonly subagents?: SubagentRunCoordinator,
    @inject(CoreTypes.RunExecutionSessionFactory) @optional() private readonly executionSessions?: RunExecutionSessionFactory,
    @inject(SharedTypes.WorkspaceRunAppService) @optional() private readonly workspaces?: WorkspaceRunAppService,
    @inject(CoreTypes.WebRetrievalService) @optional() private readonly webRetrieval?: WebRetrievalService,
    @inject(CoreTypes.MemoryContextAppService) @optional() private readonly memory?:RunMemoryContext,
    @inject(CoreTypes.ContextScopeResolver) @optional() private readonly scopes?: ContextScopeResolver,
    @inject(CoreTypes.RunTraceContext) @optional() private readonly traces?: RunTraceContext,
  ) {}

  private observeLeaseLoss(runId: string): void {
    recordTelemetry(() => this.traces?.observeSkippedAttempt?.(runId, 'lease_lost'));
  }

  private checkExecutionStop(input: StartRunInput): string | undefined {
    if (!input.executionControl || input.executionControl.shouldContinue()) return;

    const reason = input.executionControl.getStopReason() || 'lease_lost';
    if (reason === 'lease_lost') this.observeLeaseLoss(input.runId);

    return reason;
  }

  async startRun(input: StartRunInput): Promise<void> {
    const executionStartedAt = Date.now();

    const run = await this.runRepository.getById(input.runId);

    if (!run) {
      throw new Error("Run not found");
    }

    const authority = input.execution?.durable && input.executionControl?.ownerId
      ? { runId: run.id, ownerId: input.executionControl.ownerId }
      : undefined;

    if (input.execution?.durable && !authority) throw new RunExecutionLeaseLostError();

    if (["completed", "failed", "cancelled"].includes(run.status)) {
      recordTelemetry(() => this.traces?.observeSkippedAttempt?.(run.id, 'already_terminal'));
      this.loggerService.info("[NativeRunEngine] Ignoring start for terminal run", {
        runId: input.runId,
        status: run.status,
      });

      return;
    }

    recordTelemetry(() => this.traces?.observeRun?.(run));

    if (input.execution?.durable) {
      if (this.checkExecutionStop(input)) return;

      await this.restoreRunEventSequence(run.id);
    }

    if (run.cancelRequestedAt) {
      await this.finalizeCancellation(run, "pre_start_cancel_requested", authority);

      return;
    }

    if (run.statusDetail === 'queued_subagent')
      return;

    if (run.statusDetail === 'waiting_for_budget') return;

    if (input.execution?.durable && ((input.execution.version !== undefined && input.execution.version !== 1)
      || (input.execution.deadlineAt !== undefined && !Number.isFinite(Date.parse(input.execution.deadlineAt))))) {
      await this.parkForRecovery(run, new RunRecoveryRequiredError(), authority);

      return;
    }

    const persistedDeadline = input.execution?.durable && input.execution.deadlineAt;

    if (persistedDeadline && new Date(persistedDeadline).getTime() <= Date.now()) {
      if (this.checkExecutionStop(input)) return;

      await this.finalizeExecutionTimeout(run, 0, Date.now(), true, authority);
      await this.stopTerminalWorkspaceCompute(run);

      return;
    }

    if (!await this.canStartApprovalDelivery(input, run, authority)) return;

    let legacyCheckpointRequired = false;

    if (!input.execution?.durable && !input.voice && !input.subagentCoordination && !input.subagentBudget
      && run.statusDetail !== 'waiting_for_recovery') {
      const checkpoint = await this.readExecutionCheckpoint(input);

      if (!checkpoint && !await this.hasLegacyInitialAdmissionProof(run)) {
        await this.restoreRunEventSequence(run.id);
        await this.parkForRecovery(run, new RunRecoveryRequiredError(), authority);

        return;
      }

      legacyCheckpointRequired = !!checkpoint;
    }

    if (run.statusDetail === 'waiting_for_subagents'
      && !await this.subagents?.isReadyToResume(run.id, run.userId, 'execution'))
      return;

    if ((input.subagentCoordination || input.subagentBudget) && run.status === 'running')
      await this.restoreRunEventSequence(run.id);

    if (run.statusDetail === 'waiting_for_subagents'
      && await this.parkPendingApproval(run, authority))
      return;

    this.loggerService.info("[NativeRunEngine] Starting run", {
      runId: input.runId,
      userId: input.userId,
      conversationId: input.conversationId,
      providerStreamingEnabled: input.providerStreamingEnabled ?? null
    });

    if (run.statusDetail === 'waiting_for_recovery') return;

    const recoveringVoiceRun = !!input.voice && run.status === 'running';
    const recoveringDelegatedRun = !!(input.subagentCoordination || input.subagentBudget) && run.status === 'running';
    const shouldRecoverAssistantContentPrefix = run.statusDetail === 'waiting_for_approval'
      || run.statusDetail === 'waiting_for_subagents'
      || run.statusDetail === 'waiting_for_voice_context' || input.execution?.durable === true;

    if (run.statusDetail === 'waiting_for_voice_context') {
      try {
        await this.voiceGuard?.assertCurrent(input.runId, input.userId);
      }
      catch (error) {
        if (error instanceof VoiceContextSuspended) {
          return;
        }

        throw error;
      }

      const pending = await this.runApprovalService?.getPendingApprovalForRun(input.runId);

      if (pending?.status === 'pending') {
        run.statusDetail = 'waiting_for_approval';

        await this.updateExecutionRun(run, authority);

        return;
      }
    }

    run.status = "running";
    run.statusDetail = undefined;
    run.updatedAt = new Date();

    const startedRun = await this.updateExecutionRun(run, authority);

    if (startedRun.cancelRequestedAt) {
      await this.finalizeCancellation(startedRun, "start_race_cancel_requested", authority);

      return;
    }

    if (startedRun.status !== "running") {
      return;
    }

    Object.assign(run, startedRun);

    let assistantMessage: Message<MessageContentInput> | null = null;

    let assistantContentPrefix: ContentItem[] = shouldRecoverAssistantContentPrefix
      ? await this.getRecoveredAssistantContentPrefix(run)
      : [];

    const pendingAssistantText = new Map<string, string>();
    let latestKnownRun: Run = run;
    let lastRunStateCheckAt = 0;
    let lastMessageCompletedPublishedAt: number | undefined;
    let lastMessageCompletedSequence: number | undefined;
    let cancellationRequested = false;
    let executionTimedOut = false;
    let voiceBoundary: 'before_first_tool' | undefined;
    const abortController = new AbortController();
    const leaseSignal = input.executionControl?.abortSignal;
    const abortForLeaseLoss = () => abortController.abort('lease_lost');

    if (leaseSignal?.aborted) {
      this.observeLeaseLoss(run.id);
      return;
    }

    leaseSignal?.addEventListener('abort', abortForLeaseLoss, { once: true });

    const maxExecutionDurationMs = this.resolveExecutionDuration(input);
    const executionTimeoutHandle =
      maxExecutionDurationMs !== undefined
        ? scheduleRunDeadline(Date.now() + maxExecutionDurationMs, () => {
          executionTimedOut = true;

          if (!abortController.signal.aborted) {
            abortController.abort("run_execution_timeout");
          }

          this.loggerService.warn("[NativeRunEngine] Aborting run because execution time budget was exceeded", {
            runId: run.id,
            maxExecutionDurationMs,
          });
        })
        : undefined;

    const unsubscribeCancellation = await this.runCancellationBus.subscribe(
      run.id,
      () => {
        cancellationRequested = true;

        if (!abortController.signal.aborted) {
          abortController.abort("run_cancel_requested");
        }

        this.loggerService.info("[NativeRunEngine] Cancellation signal received for active run", {
          runId: run.id,
        });
      },
    );

    const shouldContinueExecution = async (
      force = false,
    ): Promise<{ continue: boolean; reason?: string }> => {
      if (executionTimedOut) {
        return { continue: false, reason: "execution_timeout" };
      }

      const reason = this.checkExecutionStop(input);

      if (reason) {
        this.loggerService.warn("[NativeRunEngine] Stopping run because execution control requested stop", {
          runId: input.runId,
          reason,
        });

        return { continue: false, reason };
      }

      if (cancellationRequested) {
        return { continue: false, reason: "cancel_requested" };
      }

      const now = Date.now();

      if (force || now - lastRunStateCheckAt >= 250) {
        const refreshedRun = await this.runRepository.getById(run.id);

        if (!refreshedRun) {
          throw new Error("Run not found");
        }

        latestKnownRun = refreshedRun;
        lastRunStateCheckAt = now;
      }

      if (latestKnownRun.cancelRequestedAt) {
        cancellationRequested = true;

        if (!abortController.signal.aborted) {
          abortController.abort("run_cancel_requested");
        }

        this.loggerService.info("[NativeRunEngine] Detected persisted cancellation request", {
          runId: input.runId,
        });

        return { continue: false, reason: "cancel_requested" };
      }

      if (this.isTerminalStatus(latestKnownRun.status)) {
        this.loggerService.info("[NativeRunEngine] Stopping run because run is already terminal", {
          runId: input.runId,
          status: latestKnownRun.status,
        });

        return { continue: false, reason: latestKnownRun.status };
      }

      return { continue: true };
    };

    let executionSession: RunExecutionSession | undefined;
    let sealed: SubagentCompletion | undefined;
    try {
      if (this.checkExecutionStop(input)) return;

      if (executionTimedOut) throw new Error('Execution deadline reached');

      if (input.agentTeam && !this.subagents) throw new RunRecoveryRequiredError();
      const recovery = recoveringDelegatedRun && input.agentTeam
        ? await this.subagents?.recoverFinalization?.(run.id, run.userId) : undefined;
      if (recovery?.kind === 'needs_decision') {
        const content = recovery.completion.message.content.filter(item => item.type !== 'tool_invocation');
        throw new SubagentWaitSuspended([], 'join', { role: 'assistant', content }, 'all', recovery);
      }
      sealed = recovery?.completion;

      if (!sealed && input.workspaceIds?.length) {
        if (!this.workspaces?.attachRunWorkspaces) throw new Error('Workspace attachment is unavailable');
        // Both initial and recovered executions hold the Run processing lease here.
        await this.workspaces.attachRunWorkspaces(input.userId, input.conversationId, input.runId,
          input.workspaceIds, abortController.signal);

        const continuation = await shouldContinueExecution(true);

        if (continuation.reason === 'lease_lost') return;
        if (!continuation.continue) throw new Error('Run stopped during workspace attachment');
      }

      executionSession = input.execution?.durable && !sealed
        ? await this.requireExecutionSession(input, abortController.signal)
        : undefined;
      const executionRequest = await this.resolveExecutionMedia(input, assistantContentPrefix, sealed);

      if (executionRequest.inputBoundary && executionSession) {
        if (!executionSession.setInputBoundary) throw new RunRecoveryRequiredError();

        executionSession.setInputBoundary(executionRequest.inputBoundary);
      }

      const joinObservation = executionRequest.subagentJoinObservation;
      if (input.contextScope && this.scopes)
        await this.scopes.resolve(input.userId, input.conversationId, input.contextScope);
      if (!sealed && (executionRequest.approvalResumeCheckpoint || executionRequest.hasDurableContinuation)) {
        await this.memory?.validateIdentityClaims?.(input.runId, input.userId, input.conversationId, input.contextScope);
      }
      let refreshed = input.instructions;
      if (input.memoryContextRange && !sealed) {
        if (!this.memory) throw new Error('Memory context cannot be verified');
        refreshed = await restoreMemoryRange(this.memory,input.memoryContextRange,refreshed,input.userId,input.contextScope,
          !!executionRequest.approvalResumeCheckpoint || executionRequest.hasDurableContinuation);
      }
      let instructions = refreshed;
      if (executionRequest.teamDecision) {
        instructions = [refreshed, joinObservation, teamDecisionNotice].filter(Boolean).join('\n\n');
      } else if (joinObservation) {
        instructions += '\n\n' + joinObservation;
      }

      if (recoveringVoiceRun)
        await this.assertVoiceRunCanRestart(input, !!executionRequest.approvalResumeCheckpoint);
      else if (recoveringDelegatedRun && !executionRequest.hasDurableContinuation
        && (await this.toolInvocationRepository.getByRunId(input.runId)).length)
        throw classifyStoredAIExecutionFailure('subagent_operation_recovery_required');

      if (legacyCheckpointRequired && !executionRequest.hasDurableContinuation) {
        await this.parkForRecovery(run, new RunRecoveryRequiredError(), authority);

        return;
      }

      let proposal: StartRunInput['firstToolProposal'];
      if (input.firstToolProposal && input.voice && this.voiceGuard?.assertProposalCurrent && !recoveringVoiceRun
        && !executionRequest.hasDurableContinuation && !executionRequest.approvalResumeCheckpoint && !input.voice.reconcilesRunIds?.length) {
        voiceBoundary = 'before_first_tool';
        await this.voiceGuard.assertProposalCurrent({
          sessionId: input.voice.sessionId, taskId: input.voice.taskId, taskRevision: input.voice.taskRevision ?? 1,
          runId: input.runId, userId: input.userId
        }, input.firstToolProposal);
        voiceBoundary = undefined;
        proposal = input.firstToolProposal;
      }

      const attachments = this.triggerAttachments(input);
      if (!sealed && await this.workflowWritesSuspended(run)) {
        await this.parkForRecovery(run, { code: 'workflow_external_writes_suspended' }, authority);
        return;
      }

      if (sealed) {
        await this.publishSealedCompletion(run, sealed);
        assistantMessage = sealed.message;
      }

      for await (const event of sealed ? [] : this.llmExecutionService.executeEvents({
        ...attachments,
        contextScope: input.contextScope,
        ...(input.fastMode && { fastMode: input.fastMode }),
        ...(input.audioUnderstanding && { audioUnderstanding: input.audioUnderstanding }),
        ...(input.videoUnderstanding && { videoUnderstanding: input.videoUnderstanding }),
        ...(input.imageEditSelection ? { imageEditSelection: input.imageEditSelection } : {}),
        subagentCoordination: input.subagentCoordination,
        subagentBudget: input.subagentBudget,
        execution: input.execution,
        executionSession,
        correctedToolAnswer: executionRequest.approvalResumeCheckpoint?.approvalRequestId ? input.voice?.correctedToolAnswer : undefined,
        firstToolProposal: proposal ?? (input.voice && executionRequest.approvalResumeCheckpoint?.approvalRequestId
          && !input.voice.reconcilesRunIds?.length ? input.firstToolProposal : undefined),
        voiceTaskCoordination: input.voice ? true : undefined,
        messages: executionRequest.messages,
        runId: input.runId,
        userId: input.userId,
        leaseOwnerId: input.executionControl?.leaseOwnerId,
        conversationId: input.conversationId,
        model: input.model,
        tools: input.tools,
        instructions: instructions && executionSession?.workspaceAdmissionNotice
          ? `${instructions}\n\n${executionSession.workspaceAdmissionNotice}`
          : instructions,
        settings: input.settings,
        providerStreamingEnabled: input.providerStreamingEnabled,
        approvalResumeCheckpoint: executionRequest.approvalResumeCheckpoint,
        assistantContentPrefix: executionRequest.assistantContentPrefix,
        abortSignal: abortController.signal,
      })) {
        const continuation = await shouldContinueExecution();

        if (!continuation.continue) {
          if (continuation.reason === "cancel_requested") {
            await this.finalizeCancellation(latestKnownRun, "execution_stopped", authority);
          } else if (continuation.reason === "execution_timeout") {
            await this.finalizeExecutionTimeout(
              latestKnownRun,
              maxExecutionDurationMs,
              executionStartedAt,
              input.execution?.durable === true,
              authority,
            );
            await this.runEventSequenceGenerator.clear(run.id);
          } else if (continuation.reason === "cancelled") {
            await this.runEventSequenceGenerator.clear(run.id);
          }

          return;
        }

        if (executionSession?.workspaceAdmissionError) throw executionSession.workspaceAdmissionError;
        const eventType = (event.event || event.type || "unknown") as string;

        if (input.execution?.durable && (eventType === 'message.completed' || eventType === 'error')) {
          await this.assertNoUncertainActions(input);
        }

        // Provider errors become run.failed or a recovery event. Only the published event owns a sequence.
        if (eventType === "error") {
          throw classifyAIExecutionFailure(event);
        }

        const proposed = eventType === 'message.completed' && input.subagentCoordination && this.subagents && 'message' in event
          ? event.message : undefined;

        this.accumulatePendingAssistantText(pendingAssistantText, eventType, event);

        if ((eventType === "tool_call" || eventType === "approval.required") && pendingAssistantText.size > 0) {
          const intermediateContent = this.consumePendingAssistantText(pendingAssistantText);
          const intermediateEvent = {
            event: "message.intermediate.completed",
            type: "message.intermediate.completed",
            message: {
              role: "assistant" as const,
              content: intermediateContent,
              conversationId: input.conversationId,
              ...(input.voice ? { voice: { ...input.voice, kind: 'task_result' as const } } : {}),
            },
          };

          const intermediateRunEvent = await this.createSequencedExecutionEvent(run.id, intermediateEvent);

          upsertAssistantDisplayContentItems(assistantContentPrefix, intermediateContent);

          await this.storeRunEventMedia(intermediateRunEvent, latestKnownRun);
          await this.appendAndPublish(intermediateRunEvent, latestKnownRun);
        }

        if (eventType === "approval.required") {
          latestKnownRun.status = "running";
          latestKnownRun.statusDetail = "waiting_for_approval";
          latestKnownRun.updatedAt = new Date();

          latestKnownRun = await this.updateExecutionRun(latestKnownRun, authority);

          if (latestKnownRun.cancelRequestedAt) {
            await this.finalizeCancellation(latestKnownRun, "approval_race_cancel_requested", authority);

            return;
          }

          if (latestKnownRun.status !== "running" || latestKnownRun.statusDetail !== "waiting_for_approval") {
            return;
          }

          // A recovery read can expose the request before the provider yields
          // this event. Keep the resume context but don't ask a second time.
          const requestId = 'approvalRequestId' in event ? event.approvalRequestId : undefined;
          if (!await this.publishPendingApproval(latestKnownRun, requestId, event)) return;

          if (!latestKnownRun.subagentId) {
            await this.toolApprovalNotificationService.notifyApprovalRequired({
              userId: latestKnownRun.userId,
              conversationId: latestKnownRun.conversationId,
              runId: latestKnownRun.id,
              approvalRequestId: (event as any).approvalRequestId,
              summary: (event as any).summary ?? null,
              gatedToolCalls: Array.isArray((event as any).gatedToolCalls)
                ? (event as any).gatedToolCalls.map((toolCall: any) => ({
                  toolName: String(toolCall.toolName ?? ''),
                  displayName: typeof toolCall.displayName === 'string' ? toolCall.displayName : null,
                }))
                : [],
            });
            if (typeof requestId === 'string') await this.reconcileApprovalNotification(latestKnownRun, requestId);
          }

          this.loggerService.info("[NativeRunEngine] Run parked waiting for tool approval", {
            runId: latestKnownRun.id,
            approvalRequestId: (event as any).approvalRequestId ?? null,
            checkpointId: (event as any).checkpointId ?? null,
          });

          // The Run is still active. Its next event may be cancellation instead of approval resumption.
          return;
        }

        // A proposal may become a continuation. Allocate its public sequence only after sealing.
        const runEvent: RunEvent = proposed
          ? { id: uuidv4(), runId: run.id, type: eventType, payload: event, sequence: 0, createdAt: new Date() }
          : await this.createSequencedExecutionEvent(run.id, event);

        if (eventType === "message.tool_invocation.updated" && "toolInvocation" in event && event.toolInvocation) {
          assistantContentPrefix = this.upsertToolInvocationContentItem(assistantContentPrefix, event.toolInvocation as ContentItem);
        }

        if (eventType === "message.reasoning_text.done" && "text" in event && typeof event.text === "string"
          && event.text.trim()) {
          upsertAssistantDisplayContentItems(assistantContentPrefix, [{
            type: "reasoning_text",
            ...(typeof event.contentItemId === "string" && event.contentItemId ? { contentItemId: event.contentItemId } : {}),
            text: event.text,
          }]);
        }

        if (eventType === "message.intermediate.completed" && "message" in event && event.message) {
          const intermediateContent = this.toIntermediateContentItems(event.message);

          upsertAssistantDisplayContentItems(assistantContentPrefix, intermediateContent);
          this.removeCompletedPendingAssistantText(pendingAssistantText, intermediateContent);

          runEvent.payload = {
            ...event,
            message: {
              ...event.message,
              role: "assistant",
              content: intermediateContent,
              conversationId: input.conversationId,
            },
          };
        }

        if (eventType === "message.completed" && "message" in event && event.message) {
          pendingAssistantText.clear();

          const [invocationPrefix, publishedAttachments] = await Promise.all([
            this.refreshToolInvocationPrefix(run.id, assistantContentPrefix),
            this.runArtifactAttachmentProvider.getPublishedAttachments(run.id, run.userId),
          ]);
          assistantContentPrefix = invocationPrefix;

          const completedMessage = withGaiaTextContentItemIds(this.withAssistantContentPrefix(event.message, assistantContentPrefix));
          const existingMediaIds = new Set(completedMessage.content
            .filter((item): item is ContentItem & { mediaId: string } => 'mediaId' in item
              && typeof item.mediaId === 'string')
            .map(item => item.mediaId));

          event.message = {
            ...completedMessage,
            id: this.getResultMessageId(run.id),
            ...(input.voice ? { voice: { ...input.voice, kind: 'task_result' as const } } : {}),
            content: [
              ...completedMessage.content,
              ...publishedAttachments.filter(item => !existingMediaIds.has(item.mediaId)),
            ],
          };
          runEvent.payload = {
            ...event,
            message: event.message,
          };
        }

        if (input.voice)
          runEvent.payload = {
            ...(runEvent.payload as Record<string, unknown>),
            voice: { ...input.voice, kind: 'task_result' as const }
          };

        await this.storeRunEventMedia(runEvent, latestKnownRun);

        if (eventType === "message.completed" && "message" in event) {
          const storedPayload = runEvent.payload as { message?: Message<ContentItem> };

          if (storedPayload.message)
            event.message = storedPayload.message;

          if (proposed) {
            if (!this.subagents || !storedPayload.message) throw new RunRecoveryRequiredError();
            const decision = await this.subagents.beginParentFinalization(run.id, run.userId,
              { eventId: runEvent.id, message: storedPayload.message }, authority);
            if (decision.kind === 'join')
              throw new SubagentWaitSuspended(decision.childRunIds, 'join', proposed);
            if (decision.kind === 'needs_decision')
              throw new SubagentWaitSuspended([], 'join', proposed, 'all', decision);

            sealed = decision.completion;
            if (sealed && sealed.eventId !== runEvent.id) throw new RunRecoveryRequiredError();
            runEvent.sequence = await this.runEventSequenceGenerator.next(run.id);
          }
        }

        await this.appendAndPublish(runEvent, latestKnownRun);

        if (eventType === "message.completed") {
          lastMessageCompletedPublishedAt = Date.now();
          lastMessageCompletedSequence = runEvent.sequence;
          this.loggerService.debug("[NativeRunEngine] Message completion published", {
            runId: run.id,
            sequence: runEvent.sequence,
            msSinceRunStart: lastMessageCompletedPublishedAt - executionStartedAt,
          });
        }

        if (eventType === "message.completed" && "message" in event && event.message) {
          assistantMessage = event.message;
        }
      }

      if (executionSession?.workspaceAdmissionError) throw executionSession.workspaceAdmissionError;
      const finalContinuation = await shouldContinueExecution(true);

      if (!finalContinuation.continue) {
        if (finalContinuation.reason === "cancel_requested") {
          await this.finalizeCancellation(latestKnownRun, "post_stream_cancel_requested", authority);
        } else if (finalContinuation.reason === "execution_timeout") {
          await this.finalizeExecutionTimeout(
            latestKnownRun,
            maxExecutionDurationMs,
            executionStartedAt,
            input.execution?.durable === true,
            authority,
          );
          await this.runEventSequenceGenerator.clear(run.id);
        } else if (finalContinuation.reason === "cancelled") {
          await this.runEventSequenceGenerator.clear(run.id);
        }

        return;
      }

      // Clear completed v2 continuations after the provider consumes their results.
      if (input.voice !== undefined || input.subagentCoordination || input.subagentBudget) {
        if (executionSession || authority) await this.runApprovalService?.completeVoiceToolBatch(run.id, executionSession?.authority ?? authority);
        else await this.runApprovalService?.completeVoiceToolBatch(run.id);
      }

      const persistedAssistantMessage = await this.resolvePersistedAssistantMessage(
        latestKnownRun,
        input.conversationId,
        input.conversationSnapshot,
        assistantMessage,
        input.voice,
        input.trimmedMessageHistory
          .filter(message => message.webSources?.entries.length)
          .map(message => message.id)
          .filter((id): id is string => !!id),
        authority,
      );

      const persistedAssistantMessageResolvedAt = Date.now();



      if (lastMessageCompletedPublishedAt) {
        this.loggerService.debug("[NativeRunEngine] Post-message completion timing", {
          runId: latestKnownRun.id,
          messageCompletedSequence: lastMessageCompletedSequence ?? null,
          stage: "resolve_persisted_assistant_message",
          msSinceMessageCompletedPublished: persistedAssistantMessageResolvedAt - lastMessageCompletedPublishedAt,
        });
      }

      if (persistedAssistantMessage?.id) {
        await this.linkToolInvocationsToMessage(latestKnownRun.id, persistedAssistantMessage.id);

        latestKnownRun.status = "completed";
        latestKnownRun.statusDetail = undefined;
        latestKnownRun.resultMessageId = persistedAssistantMessage.id;
        latestKnownRun.completedAt = new Date();
        latestKnownRun.updatedAt = new Date();

        latestKnownRun = await this.updateExecutionRun(latestKnownRun, authority);

        if (latestKnownRun.cancelRequestedAt && latestKnownRun.status !== "completed") {
          await this.finalizeCancellation(latestKnownRun, "completion_race_cancel_requested", authority);

          return;
        }

        if (latestKnownRun.status !== "completed") {
          return;
        }

        const runRowUpdatedAt = Date.now();

        if (lastMessageCompletedPublishedAt) {
          this.loggerService.debug("[NativeRunEngine] Post-message completion timing", {
            runId: latestKnownRun.id,
            messageCompletedSequence: lastMessageCompletedSequence ?? null,
            stage: "update_terminal_run_row",
            msSinceMessageCompletedPublished: runRowUpdatedAt - lastMessageCompletedPublishedAt,
            msSincePersistedAssistantMessageResolved: runRowUpdatedAt - persistedAssistantMessageResolvedAt,
          });
        }

        const runCompletedSequenceRequestedAt = Date.now();

        const completedEvent: RunEvent = {
          id: uuidv4(),
          runId: latestKnownRun.id,
          sequence: await this.runEventSequenceGenerator.next(latestKnownRun.id),
          type: "run.completed",
          payload: {
            runId: latestKnownRun.id,
            resultMessageId: persistedAssistantMessage.id,
            ...(persistedAssistantMessage.webSources ? { message: persistedAssistantMessage } : {}),
          },
          createdAt: new Date(),
        };

        const runCompletedSequenceAllocatedAt = Date.now();

        if (lastMessageCompletedPublishedAt) {
          this.loggerService.debug("[NativeRunEngine] Post-message completion timing", {
            runId: latestKnownRun.id,
            messageCompletedSequence: lastMessageCompletedSequence ?? null,
            stage: "allocate_run_completed_sequence",
            msSinceMessageCompletedPublished: runCompletedSequenceAllocatedAt - lastMessageCompletedPublishedAt,
            msWaitingForSequenceGenerator: runCompletedSequenceAllocatedAt - runCompletedSequenceRequestedAt,
          });
        }

        this.loggerService.info("[NativeRunEngine] Run completed", {
          runId: latestKnownRun.id,
          resultMessageId: persistedAssistantMessage.id,
          executionDurationMs: Date.now() - executionStartedAt,
        });

        this.metricsService.incrementCounter("runs_completed_total", 1, {
          engine_type: latestKnownRun.engineType,
        });
        this.metricsService.recordHistogram(
          "run_execution_duration_ms",
          Date.now() - executionStartedAt,
          {
            terminal_status: "completed",
            engine_type: latestKnownRun.engineType,
          },
        );

        await this.appendAndPublish(completedEvent, latestKnownRun);

        const runCompletedPublishedAt = Date.now();

        if (!latestKnownRun.subagentId && !input.watcherEvaluation) {
          await this.conversationResponseNotificationService.notifyCompletedResponse({
            userId: latestKnownRun.userId,
            conversationId: latestKnownRun.conversationId,
            messageId: persistedAssistantMessage.id ?? null,
            content: persistedAssistantMessage.content,
          });
        }

        if (lastMessageCompletedPublishedAt) {
          this.loggerService.debug("[NativeRunEngine] Post-message completion timing", {
            runId: latestKnownRun.id,
            messageCompletedSequence: lastMessageCompletedSequence ?? null,
            runCompletedSequence: completedEvent.sequence,
            stage: "publish_run_completed",
            msSinceMessageCompletedPublished: runCompletedPublishedAt - lastMessageCompletedPublishedAt,
            msSinceRunRowUpdated: runCompletedPublishedAt - runRowUpdatedAt,
          });
        }

        await this.safelyFinalizeScheduledRunCompletion(latestKnownRun.id, persistedAssistantMessage.id!);
        await this.runEventSequenceGenerator.clear(latestKnownRun.id);

        return;
      }

      await this.preserveFailedAssistantMessage(latestKnownRun, authority);

      latestKnownRun.status = "failed";
      latestKnownRun.statusDetail = undefined;

      const emptyResponseFailure = classifyAIExecutionFailure(new Error("No assistant message produced"));

      latestKnownRun.errorMessage = emptyResponseFailure.message;
      latestKnownRun.errorCode = emptyResponseFailure.code;
      latestKnownRun.errorRetryable = emptyResponseFailure.retryable;
      latestKnownRun.updatedAt = new Date();
      latestKnownRun.completedAt = latestKnownRun.updatedAt;
      latestKnownRun = await this.updateExecutionRun(latestKnownRun, authority);

      if (latestKnownRun.cancelRequestedAt && latestKnownRun.status !== "failed") {
        await this.finalizeCancellation(latestKnownRun, "empty_response_race_cancel_requested", authority);

        return;
      }

      if (latestKnownRun.status !== "failed") {
        return;
      }

      const failedEvent: RunEvent = {
        id: uuidv4(),
        runId: latestKnownRun.id,
        sequence: await this.runEventSequenceGenerator.next(latestKnownRun.id),
        type: "run.failed",
        payload: {
          runId: latestKnownRun.id,
          error: emptyResponseFailure.message,
          code: emptyResponseFailure.code,
          retryable: emptyResponseFailure.retryable,
          ...(latestKnownRun.resultMessageId ? { resultMessageId: latestKnownRun.resultMessageId } : {}),
        },
        createdAt: new Date(),
      };

      this.loggerService.error("[NativeRunEngine] Run failed", {
        runId: latestKnownRun.id,
        code: emptyResponseFailure.code,
        category: emptyResponseFailure.category,
        executionDurationMs: Date.now() - executionStartedAt,
      });

      this.metricsService.incrementCounter("runs_failed_total", 1, {
        engine_type: latestKnownRun.engineType,
      });
      this.metricsService.recordHistogram(
        "run_execution_duration_ms",
        Date.now() - executionStartedAt,
        {
          terminal_status: "failed",
          engine_type: latestKnownRun.engineType,
        },
      );

      await this.appendAndPublish(failedEvent, latestKnownRun);
      await this.safelyFinalizeScheduledRunFailure(latestKnownRun.id, emptyResponseFailure.message);

      await this.runEventSequenceGenerator.clear(latestKnownRun.id);
    } catch (cause: any) {
      const error = executionSession?.workspaceAdmissionError ?? cause;
      // Lease loss also takes precedence over a concurrent deadline or cancellation.
      if (cause instanceof RunExecutionLeaseLostError) return this.observeLeaseLoss(run.id);
      if (this.checkExecutionStop(input)) return;

      const currentRun = await this.runRepository.getById(run.id);

      if (currentRun?.status === "cancelled") {
        await this.runEventSequenceGenerator.clear(run.id);

        return;
      }

      if (
        executionTimedOut ||
        abortController.signal.reason === "run_execution_timeout"
      ) {
        await this.finalizeExecutionTimeout(
          currentRun ?? run,
          maxExecutionDurationMs,
          executionStartedAt,
          input.execution?.durable === true,
          authority,
        );
        await this.runEventSequenceGenerator.clear(run.id);

        return;
      }

      if (
        cancellationRequested ||
        abortController.signal.aborted ||
        (input.subagentBudget && isOperationCancelledError(error)) ||
        !!currentRun?.cancelRequestedAt
      ) {
        await this.finalizeCancellation(currentRun ?? run, "abort_signal", authority);

        this.metricsService.recordHistogram(
          "run_execution_duration_ms",
          Date.now() - executionStartedAt,
          {
            terminal_status: "cancelled",
            engine_type: (currentRun ?? run).engineType,
          },
        );

        return;
      }

      if (this.checkExecutionStop(input)) return;

      if (sealed && currentRun?.status === 'running') {
        // A replacement worker can publish this exact answer without another model or tool call.
        this.loggerService.warn('[NativeRunEngine] Sealed response publication requires recovery', { runId: run.id });
        return;
      }

      if (input.execution?.durable && error instanceof WorkspaceLifecycleBusyError) {
        // Preserve the attachment intent or completed start checkpoint for the next worker.
        await this.updateExecutionRun({ ...(currentRun ?? run), status: 'running', statusDetail: 'waiting_for_workspace',
          updatedAt: new Date() }, authority);
        this.loggerService.info('[NativeRunEngine] Waiting for workspace admission or lifecycle recovery', { runId: run.id });
        return;
      }

      if (input.execution?.durable && (error instanceof RunRecoveryRequiredError || error instanceof RunContextManagementError
        || error?.code === 'run_recovery_required' || error?.code === 'context_management_failed')) {
        await this.parkForRecovery(currentRun ?? run, error, authority);

        return;
      }

      if (input.voice !== undefined && error instanceof VoiceContextSuspended) {
        const checkpoint = await this.runApprovalService?.suspendForVoiceContext(run.id, authority, voiceBoundary);

        if (!checkpoint)
          throw new Error('Voice suspension requires a durable continuation', { cause });

        const waiting = await this.updateExecutionRun({
          ...(currentRun ?? run),
          status: 'running',
          statusDetail: 'waiting_for_voice_context',
          updatedAt: new Date()
        }, authority);

        if (waiting.cancelRequestedAt) {
          await this.finalizeCancellation(waiting, 'voice_hold_cancel_race', authority);

          return;
        }

        if (waiting.status !== 'running')
          return;

        const contentItems = [...assistantContentPrefix];

        if (pendingAssistantText.size)
          contentItems.push(...this.consumePendingAssistantText(pendingAssistantText));

        await this.appendAndPublish({
          id: uuidv4(),
          runId: run.id,
          sequence: await this.runEventSequenceGenerator.next(run.id),
          type: 'run.waiting_for_voice_context',
          payload: {
            taskId: error.taskId,
            holdId: error.holdId,
            question: error.question,
            checkpointId: checkpoint.id,
            contentItems
          },
          createdAt: new Date()
        }, waiting);

        this.loggerService.info(
          'Voice Run parked for clarification',
          { runId: run.id, taskId: error.taskId, holdId: error.holdId }
        );

        return;
      }

      let failureCause: unknown = error;

      if (input.subagentCoordination && error instanceof SubagentWaitSuspended) {
        try {
          await this.parkForSubagents(currentRun ?? run, error, assistantContentPrefix, pendingAssistantText, authority);

          return;
        } catch (suspensionError) {
          if (suspensionError instanceof RunExecutionLeaseLostError) return this.observeLeaseLoss(run.id);
          // A failed wait handoff must settle the Run, rather than escaping with status running.
          failureCause = suspensionError;
        }
      }

      const failure = classifyAIExecutionFailure(failureCause);

      if (input.execution?.durable && ['subagent_budget_exhausted', 'subagent_budget_capacity_unknown', 'subagent_budget_pricing_unknown', 'execution_deadline_exceeded', 'tool_round_limit_exceeded'].includes(failure.code)) {
        await this.parkForBudget(currentRun ?? run, failure, authority);

        return;
      }

      await this.preserveFailedAssistantMessage(run, authority, failure);

      run.status = "failed";
      run.statusDetail = undefined;
      run.errorMessage = failure.message;
      run.errorCode = failure.code;
      run.errorRetryable = failure.retryable;
      run.updatedAt = new Date();
      run.completedAt = run.updatedAt;
      const failedRun = await this.updateExecutionRun(run, authority);

      if (failedRun.cancelRequestedAt && failedRun.status !== "failed") {
        await this.finalizeCancellation(failedRun, "failure_race_cancel_requested", authority);

        return;
      }

      if (failedRun.status !== "failed") {
        return;
      }

      const failedEvent: RunEvent = {
        id: uuidv4(),
        runId: run.id,
        sequence: await this.runEventSequenceGenerator.next(run.id),
        type: "run.failed",
        payload: {
          runId: run.id,
          error: failure.message,
          code: failure.code,
          retryable: failure.retryable,
          ...(run.resultMessageId ? { resultMessageId: run.resultMessageId } : {}),
        },
        createdAt: new Date(),
      };

      this.loggerService.error("[NativeRunEngine] Run errored", {
        runId: run.id,
        code: failure.code,
        category: failure.category,
        executionDurationMs: Date.now() - executionStartedAt,
      });

      this.metricsService.incrementCounter("runs_failed_total", 1, {
        engine_type: run.engineType,
      });
      this.metricsService.recordHistogram(
        "run_execution_duration_ms",
        Date.now() - executionStartedAt,
        {
          terminal_status: "failed",
          engine_type: run.engineType,
        },
      );

      await this.appendAndPublish(failedEvent, run);
      await this.safelyFinalizeScheduledRunFailure(run.id, failure.message);
      await this.runEventSequenceGenerator.clear(run.id);

      throw failure;
    } finally {
      leaseSignal?.removeEventListener('abort', abortForLeaseLoss);

      await this.stopTerminalWorkspaceCompute(run);

      if (executionTimeoutHandle) {
        executionTimeoutHandle();
      }

      unsubscribeCancellation();
    }
  }

  async failRunBeforeStart(runId: string, error: unknown): Promise<void> {
    const run = await this.runRepository.getById(runId);

    if (!run || ["completed", "failed", "cancelled"].includes(run.status)) return;

    await this.restoreRunEventSequence(run.id);

    if (run.cancelRequestedAt) {
      await this.finalizeCancellation(run, 'preparation_cancel_requested');
      return;
    }

    const failure = classifyAIExecutionFailure(error);
    const failed = await this.runRepository.update({
      ...run,
      status: 'failed',
      statusDetail: undefined,
      errorMessage: failure.message,
      errorCode: failure.code,
      errorRetryable: failure.retryable,
      updatedAt: new Date(),
    });

    if (failed.cancelRequestedAt && failed.status !== 'failed') {
      await this.finalizeCancellation(failed, 'preparation_cancel_race');
      return;
    }

    if (failed.status !== 'failed') return;

    await this.appendAndPublish({
      id: uuidv4(), runId, sequence: await this.runEventSequenceGenerator.next(runId),
      type: 'run.failed',
      payload: { runId, error: failure.message, code: failure.code, retryable: failure.retryable },
      createdAt: new Date(),
    }, failed);
    await this.safelyFinalizeScheduledRunFailure(runId, failure.message);
    await this.runEventSequenceGenerator.clear(runId);
  }

  async cancelRun(runId: string): Promise<RunCancellationResult> {
    const run = await this.runRepository.getById(runId);

    if (!run) {
      throw new Error("Run not found");
    }

    if (["completed", "failed", "cancelled"].includes(run.status)) {
      this.loggerService.debug("[NativeRunEngine] Cancel ignored for terminal run", {
        runId,
        status: run.status
      });

      return { runId: run.id, status: "cancelled" };
    }

    await this.restoreRunEventSequence(run.id);

    if (run.cancelRequestedAt) {
      this.loggerService.debug("[NativeRunEngine] Cancellation was already requested; republishing signal", {
        runId,
        status: run.status,
      });

      await this.runCancellationBus.publish(runId);

      if (run.status !== "cancelled") {
        this.scheduleCancellationFinalizer(run.id);
      }

      return { runId: run.id, status: run.status === "cancelled" ? "cancelled" : "cancelling" };
    }

    const now = new Date();

    run.cancelRequestedAt = now;
    run.updatedAt = now;
    this.metricsService.incrementCounter("runs_cancel_requested_total", 1, {
      engine_type: run.engineType,
      run_status: run.status,
    });

    const cancelRequestedEvent: RunEvent = {
      id: uuidv4(),
      runId: run.id,
      sequence: await this.runEventSequenceGenerator.next(run.id),
      type: "run.cancel_requested",
      payload: { runId: run.id },
      createdAt: now,
    };

    if (run.status === "queued") {
      await this.cancelPendingToolCalls(run);
      run.status = "cancelled";
      run.statusDetail = undefined;
      run.completedAt = now;
      const cancelledRun = await this.runRepository.update(run);

      if (cancelledRun.status !== "cancelled") {
        return { runId: cancelledRun.id, status: "cancelled" };
      }

      Object.assign(run, cancelledRun);

      const cancelEvent: RunEvent = {
        id: uuidv4(),
        runId: run.id,
        sequence: await this.runEventSequenceGenerator.next(run.id),
        type: "run.cancelled",
        payload: {
          runId: run.id,
          ...(run.resultMessageId ? { resultMessageId: run.resultMessageId } : {})
        },
        createdAt: now,
      };

      this.loggerService.info("[NativeRunEngine] Queued run cancelled before execution started", {
        runId: run.id,
      });

      await this.appendAndPublish(cancelRequestedEvent, run);
      await this.appendAndPublish(cancelEvent, run);
      await this.safelyFinalizeScheduledRunCancellation(run.id, undefined);
      await this.runCancellationBus.publish(run.id);
      await this.runEventSequenceGenerator.clear(run.id);
      await this.runLiveEventBuffer.clear(run.id);
      await this.stopTerminalWorkspaceCompute(run);

      return { runId: run.id, status: "cancelled" };
    }

    run.statusDetail = "cancelling";
    const cancellingRun = await this.runRepository.update(run);

    if (this.isTerminalStatus(cancellingRun.status)) {
      return { runId: cancellingRun.id, status: "cancelled" };
    }

    Object.assign(run, cancellingRun);

    this.loggerService.info("[NativeRunEngine] Cancellation requested for active run", {
      runId: run.id,
      status: run.status,
      cancelRequestedAt: now.toISOString(),
    });

    // Abort immediately, but retain the publication barrier for terminal finalization.
    const publication = this.appendAndPublish(cancelRequestedEvent, run).finally(() => {
      this.cancellationRequestPublications.delete(run.id);
    });

    this.cancellationRequestPublications.set(run.id, publication);

    await Promise.all([
      publication,
      this.runCancellationBus.publish(run.id),
    ]);

    this.scheduleCancellationFinalizer(run.id);

    return { runId: run.id, status: "cancelling" };
  }

  private triggerAttachments(input: StartRunInput) {
    const trigger = input.trimmedMessageHistory.find(
      message => message.id === input.triggerMessageId && message.role === 'user'
    );
    const triggerImageIds = trigger?.content.flatMap(item => item.type === 'image' ? [item.mediaId] : []);
    if (input.imageEditSelection && triggerImageIds?.[0] !== input.imageEditSelection.maskSourceMediaId) {
      throw classifyStoredAIExecutionFailure('provider_request_rejected');
    }

    // A selection does not authorize a generation tool to send the entire file.
    const audio = trigger?.content.flatMap(item => item.type === 'audio' ? [item.mediaId] : []);
    const video = trigger?.content.flatMap(item => item.type === 'video' ? [item.mediaId] : []);
    const partialVideo = input.videoUnderstanding?.review === 'range';
    const rangeRestrictedMediaIds = [
      ...(input.audioUnderstanding ? audio ?? [] : []),
      ...(partialVideo ? video ?? [] : []),
    ];

    return {
      triggerImageIds,
      triggerAudioIds: input.audioUnderstanding ? [] : audio,
      triggerVideoIds: partialVideo ? [] : video,
      ...(rangeRestrictedMediaIds.length && { rangeRestrictedMediaIds }),
    };
  }

  private async workflowWritesSuspended(run: Run): Promise<boolean> {
    if (run.origin !== 'workflow' && !run.rootRunId) return false;
    if (this.configService.getOptionalBoolean('workflows.suspendExternalWrites') !== true) return false;
    return requiresWorkflowRestoreHold(run, this.runRepository);
  }

  private async restoreRunEventSequence(runId: string): Promise<void> {
    const latest = await latestRunEventSequence(this.runEventRepository, runId);

    // Initialization preserves an active allocator, including unpersisted live events.
    await this.runEventSequenceGenerator.initialize(runId, latest);
  }

  private async finalizeCancellation(
    run: Run,
    source: string,
    authority?: RunExecutionAuthority,
  ): Promise<void> {
    await this.cancellationRequestPublications.get(run.id);

    const latestRun = await this.runRepository.getById(run.id);
    const runToCancel = latestRun ?? run;

    if (this.isTerminalStatus(runToCancel.status)) {
      this.clearCancellationFinalizer(runToCancel.id);

      return;
    }

    this.clearCancellationFinalizer(runToCancel.id);

    await this.cancelPendingToolCalls(runToCancel, authority);

    const now = new Date();

    runToCancel.status = "cancelled";
    runToCancel.statusDetail = undefined;
    runToCancel.completedAt = now;
    runToCancel.updatedAt = now;
    runToCancel.cancelRequestedAt = runToCancel.cancelRequestedAt ?? now;
    const cancelledRun = await this.updateExecutionRun(runToCancel, authority);

    if (cancelledRun.status !== "cancelled") {
      return;
    }

    Object.assign(runToCancel, cancelledRun);

    const cancelEvent: RunEvent = {
      id: uuidv4(),
      runId: runToCancel.id,
      sequence: await this.runEventSequenceGenerator.next(runToCancel.id),
      type: "run.cancelled",
      payload: {
        runId: runToCancel.id,
        source,
        ...(runToCancel.resultMessageId ? { resultMessageId: runToCancel.resultMessageId } : {}),
      },
      createdAt: now,
    };

    this.loggerService.info("[NativeRunEngine] Run cancelled", {
      runId: runToCancel.id,
      source,
      cancelToStopMs: runToCancel.cancelRequestedAt
        ? Math.max(0, now.getTime() - runToCancel.cancelRequestedAt.getTime())
        : 0,
    });

    this.metricsService.incrementCounter("runs_cancelled_total", 1, {
      engine_type: runToCancel.engineType,
      cancel_source: source,
    });

    if (runToCancel.cancelRequestedAt) {
      this.metricsService.recordHistogram(
        "run_cancel_to_stop_ms",
        Math.max(0, now.getTime() - runToCancel.cancelRequestedAt.getTime()),
        {
          engine_type: runToCancel.engineType,
          cancel_source: source,
        },
      );
    }

    await this.appendAndPublish(cancelEvent, runToCancel);
    await this.safelyFinalizeScheduledRunCancellation(runToCancel.id, source);
    await this.runLiveEventBuffer.clear(runToCancel.id);
    await this.runEventSequenceGenerator.clear(runToCancel.id);
    await this.stopTerminalWorkspaceCompute(runToCancel);
  }

  private scheduleCancellationFinalizer(runId: string): void {
    if (this.cancellationFinalizerTimers.has(runId)) {
      return;
    }

    const delayMs = this.getCancellationForceFinalizeAfterMs();
    const timer = setTimeout(() => {
      this.cancellationFinalizerTimers.delete(runId);
      void this.finalizeCancellationAfterGrace(runId);
    }, delayMs);

    (timer as { unref?: () => void }).unref?.();

    this.cancellationFinalizerTimers.set(runId, timer);
  }

  private clearCancellationFinalizer(runId: string): void {
    const timer = this.cancellationFinalizerTimers.get(runId);

    if (!timer) {
      return;
    }

    clearTimeout(timer);
    this.cancellationFinalizerTimers.delete(runId);
  }

  private async finalizeCancellationAfterGrace(runId: string): Promise<void> {
    try {
      const run = await this.runRepository.getById(runId);

      if (!run || this.isTerminalStatus(run.status) || !run.cancelRequestedAt) {
        return;
      }

      await this.finalizeCancellation(run, "cancel_grace_elapsed");
    } catch (error: any) {
      this.loggerService.error("[NativeRunEngine] Forced cancellation finalizer failed", {
        runId,
        error: error?.message || String(error),
      });
    }
  }

  private getCancellationForceFinalizeAfterMs(): number {
    const configured = this.configService.getOptionalNumber("runs.cancellation.forceFinalizeAfterMs");

    if (configured === undefined || configured <= 0) {
      return NativeRunEngine.DEFAULT_CANCELLATION_FORCE_FINALIZE_AFTER_MS;
    }

    return configured;
  }

  private async cancelPendingToolCalls(run: Run, authority?: RunExecutionAuthority): Promise<void> {
    if (authority) await this.runApprovalService?.cancelActiveCheckpoint(run.id, authority);
    else await this.runApprovalService?.cancelActiveCheckpoint(run.id);
    // Save the same result identity after durable invocation cancellation events are projected.
    await this.preserveFailedAssistantMessage(run, authority);
  }

  private async preserveFailedAssistantMessage(
    run: Run,
    authority?: RunExecutionAuthority,
    failure?: AIExecutionFailure
  ): Promise<void> {
    try {
      await this.flushDurableAppends(run.id);
    } catch (error) {
      // A failed event batch must not prevent saving the still-buffered partial message.
      this.loggerService.error("[NativeRunEngine] Could not flush partial assistant events", {
        runId: run.id,
        code: classifyAIExecutionFailure(error).code,
      });
    }

    try {
      const message = await this.resolvePartialAssistantMessage(run, authority, failure);

      if (message?.id) {
        await this.linkToolInvocationsToMessage(run.id, message.id);

        run.resultMessageId = message.id;
      }
    } catch (error) {
      if (error instanceof RunExecutionLeaseLostError) throw error;

      // Failure to save partial output must not hide the original terminal error.
      // Buffered events remain recoverable only for their bounded lifetime. A total storage
      // outage cannot guarantee restart durability; never claim that unsaved output is durable.
      this.loggerService.error("[NativeRunEngine] Could not preserve partial assistant output", {
        runId: run.id,
        code: classifyAIExecutionFailure(error).code,
      });
    }
  }

  private async resolvePartialAssistantMessage(
    run: Run,
    authority?: RunExecutionAuthority,
    failure?: AIExecutionFailure
  ): Promise<Message | null> {
    const snapshot = await this.runRecoverySnapshotService.getSnapshot(run);
    const recovery = await overlayLiveRunRecovery(run, snapshot, this.runEventRepository, this.runLiveEventBuffer);

    const partialMessage = recovery.partialMessage;

    if (!partialMessage) {
      return null;
    }

    let content: Message["content"] = [];

    if (partialMessage.contentItems?.length) {
      content.push(...partialMessage.contentItems);
    }

    if (content.length === 0) {
      return null;
    }

    try {
      // A provider can fail after durable tool completion but before yielding its display event.
      content = await this.refreshToolInvocationPrefix(run.id, content);
    } catch (error) {
      this.loggerService.warn("[NativeRunEngine] Could not reconcile partial tool outcomes", {
        runId: run.id,
        code: classifyAIExecutionFailure(error).code,
      });
    }

    if (failure?.code === 'tool_preparation_failed') {
      await this.failUnpreparedToolInvocations(run, content, failure);
    }

    const voice = (await this.executionSnapshots?.getByRunId(run.id))?.input.voice;

    return this.resolvePersistedAssistantMessage(run, run.conversationId, undefined, {
      role: "assistant",
      conversationId: run.conversationId,
      content,
    }, voice, undefined, authority);
  }

  private async failUnpreparedToolInvocations(
    run: Run,
    content: Message['content'],
    failure: AIExecutionFailure
  ): Promise<void> {
    for (const [index, item] of content.entries()) {
      if (item.type !== 'tool_invocation' || item.status !== 'started') continue;

      const invocation = await this.toolInvocationRepository.getById(item.toolInvocationId);

      if (!invocation || invocation.runId !== run.id || invocation.status !== 'started') continue;

      const saved = await this.toolInvocationRepository.upsert({
        ...invocation,
        status: 'failed',
        displayResult: {
          value: {
            error: {
              code: failure.code,
              message: failure.message,
              retryable: false,
              executionState: 'not_executed',
            },
          },
        },
      });

      const toolInvocation = toToolInvocationContentItem(saved);
      content[index] = mergeToolInvocationContent(item, toolInvocation);

      await this.appendAndPublish({
        id: uuidv4(),
        runId: run.id,
        sequence: await this.runEventSequenceGenerator.next(run.id),
        type: 'message.tool_invocation.updated',
        payload: { toolInvocation },
        createdAt: new Date(),
      }, run);
    }
  }

  private async parkForRecovery(run: Run, error: unknown, authority?: RunExecutionAuthority): Promise<void> {
    const explanation = runRecoveryExplanation(error);
    const waiting = {
      ...run,
      status: 'running' as const,
      statusDetail: 'waiting_for_recovery' as const,
      errorCode: explanation.code,
      errorMessage: explanation.message,
      errorRetryable: false,
      updatedAt: new Date()
    };

    this.metricsService.incrementCounter('run_recovery_required_total', 1, { code: explanation.code });
    const parked = await this.updateExecutionRun(waiting, authority);

    if (parked.cancelRequestedAt) {
      await this.finalizeCancellation(parked, 'recovery_wait_cancel_race', authority);

      return;
    }

    if (parked.status !== 'running') return;

    await this.appendAndPublish({
      id: uuidv4(),
      runId: waiting.id,
      sequence: await this.runEventSequenceGenerator.next(waiting.id),
      type: 'run.recovery_required',
      payload: { runId: waiting.id, code: explanation.code, error: explanation.message, retryable: false },
      createdAt: new Date()
    }, parked);
  }

  private async hasLegacyInitialAdmissionProof(run: Run): Promise<boolean> {
    if (run.status !== 'queued') return false;

    const [events, invocations] = await Promise.all([
      this.runEventRepository.list(run.id), this.toolInvocationRepository.getByRunId(run.id),
    ]);
    // A stale queued label cannot prove work never started. Require the original
    // admission event and no recorded model/tool progress before a fresh request.
    return !!events?.some(event => event.type === 'run.created')
      && events.every(event => event.type === 'run.created') && !!invocations && invocations.length === 0;
  }

  private async parkForBudget(
    run: Run,
    failure: { code: string; message: string },
    authority?: RunExecutionAuthority,
  ): Promise<void> {
    const parked = await this.updateExecutionRun({
      ...run,
      status: 'running',
      statusDetail: 'waiting_for_budget',
      errorCode: failure.code,
      errorMessage: failure.message,
      errorRetryable: false,
      updatedAt: new Date()
    }, authority);

    if (parked.cancelRequestedAt) {
      await this.finalizeCancellation(parked, 'budget_wait_cancel_race', authority);

      return;
    }

    if (parked.status !== 'running') return;
    // Checkpoints, completed tools and active children remain intact. A budget
    // extension cannot silently authorize replay of an uncertain external action.
    await this.appendAndPublish({
      id: uuidv4(),
      runId: run.id,
      sequence: await this.runEventSequenceGenerator.next(run.id),
      type: 'run.waiting_for_budget',
      payload: { runId: run.id, code: failure.code, error: failure.message, retryable: false },
      createdAt: new Date()
    }, parked);
  }

  private async finalizeExecutionTimeout(
    run: Run,
    maxExecutionDurationMs: number | undefined,
    executionStartedAt: number,
    durable = false,
    authority?: RunExecutionAuthority,
  ): Promise<void> {
    if (this.isTerminalStatus(run.status)) {
      return;
    }

    const now = new Date();
    const failure = classifyAIExecutionFailure(durable
      ? { code: 'execution_deadline_exceeded' }
      : { category: 'timeout' });

    if (durable) {
      await this.parkForBudget(run, failure, authority);

      return;
    }

    await this.preserveFailedAssistantMessage(run, authority);

    run.status = "failed";
    run.statusDetail = undefined;
    run.errorMessage = failure.message;
    run.errorCode = failure.code;
    run.errorRetryable = failure.retryable;
    run.updatedAt = now;
    run.completedAt = now;
    const failedRun = await this.updateExecutionRun(run, authority);

    if (failedRun.cancelRequestedAt && failedRun.status !== "failed") {
      await this.finalizeCancellation(failedRun, "timeout_race_cancel_requested", authority);

      return;
    }

    if (failedRun.status !== "failed") {
      return;
    }

    const failedEvent: RunEvent = {
      id: uuidv4(),
      runId: run.id,
      sequence: await this.runEventSequenceGenerator.next(run.id),
      type: "run.failed",
      payload: {
        runId: run.id,
        error: failure.message,
        code: failure.code,
        retryable: failure.retryable,
        reason: "execution_timeout",
        ...(run.resultMessageId ? { resultMessageId: run.resultMessageId } : {}),
      },
      createdAt: now,
    };

    this.loggerService.error("[NativeRunEngine] Run failed because execution time budget was exceeded", {
      runId: run.id,
      maxExecutionDurationMs,
      executionDurationMs: Date.now() - executionStartedAt,
    });

    this.metricsService.incrementCounter("runs_timed_out_total", 1, {
      engine_type: run.engineType,
    });
    this.metricsService.incrementCounter("runs_failed_total", 1, {
      engine_type: run.engineType,
      failure_reason: "execution_timeout",
    });
    this.metricsService.recordHistogram(
      "run_execution_duration_ms",
      Date.now() - executionStartedAt,
      {
        terminal_status: "failed",
        engine_type: run.engineType,
        failure_reason: "execution_timeout",
      },
    );

    await this.appendAndPublish(failedEvent, run);
    await this.safelyFinalizeScheduledRunFailure(run.id, failure.message);
  }

  private async safelyFinalizeScheduledRunCompletion(runId: string, resultMessageId: string): Promise<void> {
    await this.notifySubagentTerminal(runId);
    try {
      await this.scheduledTaskRunLifecycleService.handleRunCompleted(runId, resultMessageId);
    } catch (error: any) {
      this.loggerService.error("[NativeRunEngine] Failed to finalize scheduled run completion", {
        runId,
        resultMessageId,
        error: error?.message || String(error),
      });
    }
  }

  private async linkToolInvocationsToMessage(runId: string, messageId: string): Promise<void> {
    try {
      await this.toolInvocationRepository.linkToMessageByRunId(runId, messageId);
    } catch (error) {
      this.loggerService.warn("[NativeRunEngine] Failed to link tool invocations to assistant message", {
        runId,
        messageId,
        error,
      });
    }
  }

  private async safelyFinalizeScheduledRunFailure(runId: string, errorMessage: string): Promise<void> {
    await this.notifySubagentTerminal(runId);
    try {
      await this.scheduledTaskRunLifecycleService.handleRunFailed(runId, errorMessage);
    } catch (error: any) {
      this.loggerService.error("[NativeRunEngine] Failed to finalize scheduled run failure", {
        runId,
        errorMessage,
        error: error?.message || String(error),
      });
    }
  }

  private async safelyFinalizeScheduledRunCancellation(runId: string, reason?: string): Promise<void> {
    await this.notifySubagentTerminal(runId);
    try {
      await this.scheduledTaskRunLifecycleService.handleRunCancelled(runId, reason);
    } catch (error: any) {
      this.loggerService.error("[NativeRunEngine] Failed to finalize scheduled run cancellation", {
        runId,
        reason,
        error: error?.message || String(error),
      });
    }
  }

  private resolveExecutionDuration(input: StartRunInput): number | undefined {
    if (!input.execution) return this.getMaxExecutionDurationMs();

    if (!input.execution.deadlineAt) return undefined;

    return Math.max(0, new Date(input.execution.deadlineAt).getTime() - Date.now());
  }

  private getMaxExecutionDurationMs(): number | undefined {
    const configuredDuration = this.configService.getOptionalNumber(
      "queues.registry.runs.execution.maxDurationMs",
    );

    if (configuredDuration === undefined || configuredDuration <= 0) {
      return undefined;
    }

    return Math.floor(configuredDuration);
  }

  private async notifySubagentTerminal(runId: string): Promise<void> {
    if (!this.subagents)
      return;

    try {
      const run = await this.runRepository.getById(runId);
      if (run)
        await this.subagents.onRunTerminal(runId, run.userId);
    } catch (error) {
      this.loggerService.warn('Subagent terminal wakeup will require recovery', { runId, error });
    }
  }

  private async canStartApprovalDelivery(input: StartRunInput, run: Run, authority?: RunExecutionAuthority): Promise<boolean> {
    const requestId = input.executionControl?.approvalRequestId;
    const voiceWait = run.statusDetail === 'waiting_for_voice_context';
    if (requestId && run.statusDetail && run.statusDetail !== 'waiting_for_approval' && !(input.voice && voiceWait))
      return false;

    // A stalled delivery of the original job has no approval ID. A worker can
    // also die between saving the request and recording the wait on the Run.
    if (!requestId && run.status !== 'running' && !run.parentRunId && !input.voice) return true;
    const checkpoint = await this.runApprovalService?.getActiveCheckpointForRun(run.id);
    const decided = checkpoint?.status === 'approved' || checkpoint?.status === 'rejected';
    if (requestId && (!decided || checkpoint.approvalRequestId !== requestId)) return false;
    if (run.statusDetail === 'waiting_for_approval' && !decided) return false;
    if (!checkpoint?.approvalRequestId) return true;

    if (checkpoint.status === 'waiting' || checkpoint.toolCalls?.some(call => call.approvalStatus === 'pending'))
      return this.handlePendingRedelivery(run, authority);
    if (run.parentRunId && this.runApprovalService?.canResumeChildApproval
      && !await this.runApprovalService.canResumeChildApproval(checkpoint, run.userId)) return false;
    if (!decided) return true;

    if (!run.subagentId) await this.reconcileApprovalNotification(run, checkpoint.approvalRequestId);
    return !input.voice || voiceWait || this.canResumeVoiceDecision(run, authority);
  }

  private async handlePendingRedelivery(run: Run, authority?: RunExecutionAuthority): Promise<boolean> {
    // These waits already check for pending consent after their own guard.
    if (run.statusDetail === 'waiting_for_voice_context' || run.statusDetail === 'waiting_for_subagents') return true;
    if (!run.statusDetail) await this.parkPendingApproval(run, authority);
    return false;
  }

  private async canResumeVoiceDecision(run: Run, authority?: RunExecutionAuthority): Promise<boolean> {
    try {
      await this.voiceGuard?.assertCurrent(run.id, run.userId);
      return true;
    } catch (error) {
      if (!(error instanceof VoiceContextSuspended)) throw error;
      if (!run.statusDetail || run.statusDetail === 'waiting_for_approval')
        await this.updateExecutionRun({ ...run, statusDetail: 'waiting_for_voice_context', updatedAt: new Date() }, authority);
      return false;
    }
  }

  private async readApprovalDecision(runId: string, requestId: string): Promise<'approved' | 'rejected' | undefined> {
    const checkpoint = await this.runApprovalService?.getActiveCheckpointForRun(runId);
    if (checkpoint?.approvalRequestId !== requestId) return undefined;
    if (checkpoint.status === 'approved' || checkpoint.status === 'rejected') return checkpoint.status;
    return undefined;
  }

  private async publishPendingApproval(
    run: Run, requestId: string | undefined, payload: { event?: string; type?: string },
  ): Promise<boolean> {
    const draft = { id: uuidv4(), runId: run.id, type: 'approval.required', payload, createdAt: new Date() };
    await this.storeRunEventMedia(draft, run);
    const publishStartedAt = Date.now();
    await this.flushDurableAppends(run.id);
    const appendStartedAt = Date.now();
    const stored = await this.appendPendingApproval(draft, requestId);
    if (!stored) return false;
    await this.publishAppendedEvent(stored, run, publishStartedAt, appendStartedAt);
    return true;
  }

  private async appendPendingApproval(draft: Omit<RunEvent, 'sequence'>, requestId?: string): Promise<RunEvent | null> {
    if (requestId && this.runEventRepository.appendForPendingApproval)
      return this.runEventRepository.appendForPendingApproval(draft, requestId);

    // Older event stores cannot check consent in the append transaction.
    if (requestId && await this.readApprovalDecision(draft.runId, requestId)) return null;
    const event = { ...draft, sequence: await this.runEventSequenceGenerator.next(draft.runId) };
    await this.runEventRepository.append(event);
    return event;
  }

  private async reconcileApprovalNotification(run: Run, requestId: string): Promise<void> {
    // A cancellation or a decision held for voice context can resolve the
    // notification before it exists, without starting a successor right away.
    try {
      const current = await this.runRepository.getById(run.id);
      const decision = current?.cancelRequestedAt || current?.status === 'cancelled'
        ? 'cancelled' : await this.readApprovalDecision(run.id, requestId);
      if (decision) await this.toolApprovalNotificationService.resolveApprovalNotification({
        userId: run.userId, approvalRequestId: requestId, decision,
      });
    } catch (error) {
      // Notification cleanup must not turn a persisted approval wait into a failed Run.
      this.loggerService.warn('[NativeRunEngine] Could not reconcile approval notification', { runId: run.id, error });
    }
  }

  private async parkPendingApproval(run: Run, authority?: RunExecutionAuthority): Promise<boolean> {
    const pending = await this.runApprovalService?.getPendingApprovalForRun(run.id);

    if (pending?.status !== 'pending')
      return false;

    const waiting = await this.updateExecutionRun({ ...run, statusDetail: 'waiting_for_approval', updatedAt: new Date() }, authority);

    if (waiting.cancelRequestedAt) {
      await this.finalizeCancellation(waiting, 'subagent_approval_cancel_race', authority);
      return true;
    }

    if (waiting.status === 'running') {
      await this.publishPendingApproval(waiting, pending.approvalRequestId, {
        event: 'approval.required', type: 'approval.required', ...pending,
      });
    }

    return true;
  }

  private async parkForSubagents(
    run: Run,
    error: SubagentWaitSuspended,
    prefix: ContentItem[],
    pendingText: Map<string, string>,
    authority?: RunExecutionAuthority,
  ): Promise<void> {
    const authorityArgs: [] | [RunExecutionAuthority] = authority ? [authority] : [];
    const checkpoint = error.mode === 'join'
      ? await this.runApprovalService?.suspendForSubagentJoin(run.id, error.proposedCompletion, ...authorityArgs)
      : await this.runApprovalService?.suspendForSubagents(run.id, ...authorityArgs);

    if (!checkpoint || !this.subagents)
      throw new Error('Subagent suspension requires a durable coordinator and continuation');

    if (error.decision) {
      await this.runApprovalService!.recordSubagentJoinObservation(checkpoint.id, error.decision.observation, [], authority);
    }

    // Persist the wait before publishing the parked Run. Recovery cannot race a missing predicate.
    await this.subagents.park(run.id, run.userId, error.childRunIds, error.mode, error.matchMode, checkpoint.id, authority,
      error.decision?.revision);
    const waiting = await this.updateExecutionRun({ ...run, status: 'running', statusDetail: 'waiting_for_subagents', updatedAt: new Date() }, authority);

    if (waiting.cancelRequestedAt) {
      await this.finalizeCancellation(waiting, 'subagent_wait_cancel_race', authority);
      return;
    }

    if (waiting.status !== 'running')
      return;

    const contentItems = [...prefix, ...this.consumePendingAssistantText(pendingText)];

    await this.appendAndPublish({
      id: uuidv4(), runId: run.id,
      sequence: await this.runEventSequenceGenerator.next(run.id),
      type: 'run.waiting_for_subagents',
      payload: { checkpointId: checkpoint.id, childRunIds: [...error.childRunIds], reason: error.mode, matchMode: error.matchMode, contentItems },
      createdAt: new Date(),
    }, waiting);

    // Recheck after publishing the parked Run. The dispatch sweep repairs missed wakeups.
    await this.subagents.notifyWaitRegistered?.(run.id, run.userId).catch(() => {
      this.loggerService.warn('[NativeRunEngine] Subagent wait requires dispatch reconciliation', { runId: run.id });
    });
  }

  private async assertVoiceRunCanRestart(input: StartRunInput, hasCheckpoint: boolean): Promise<void> {
    const [operations, invocations] = await Promise.all([
      this.voiceOperations?.list(input.runId, input.userId) ?? [],
      this.toolInvocationRepository.getByRunId(input.runId),
    ]);

    // A new provider request has new call IDs. Replaying the original prompt cannot safely resume tools.
    // The invocation fallback also protects tasks accepted before the operation-ledger migration.
    if (hasCheckpoint && operations.every(operation => operation.state === 'completed'))
      return;

    if (operations.length || invocations.length)
      throw classifyStoredAIExecutionFailure('voice_operation_recovery_required');
  }

  private async updateExecutionRun(run: Run, authority?: RunExecutionAuthority): Promise<Run> {
    const saved = await (authority ? this.runRepository.update(run, authority) : this.runRepository.update(run));
    recordTelemetry(() => this.traces?.observeRun?.(saved));
    return saved;
  }

  private async stopTerminalWorkspaceCompute(run: Run): Promise<void> {
    try {
      const current = await this.runRepository.getById(run.id);

      if (current) recordTelemetry(() => this.traces?.observeRun?.(current));
      if (current && this.isTerminalStatus(current.status)) {
        await this.workspaces?.onRunTerminal?.(run.id, run.userId);
      }
    } catch {
      // The workspace reconciler retries cleanup without changing the terminal Run result.
      this.loggerService.warn('[NativeRunEngine] Workspace compute cleanup deferred', { runId: run.id });
    }
  }

  private async requireExecutionSession(input: StartRunInput, signal: AbortSignal) {
    if (!this.executionSessions || !input.executionControl?.ownerId || !input.execution) {
      throw new RunRecoveryRequiredError();
    }

    await this.reconcileWorkspaceActions(input, signal);
    await this.assertNoUncertainActions(input);

    const coding = input.tools?.some((tool) => tool.name === 'gaiaCodeRepository');
    return this.executionSessions.create({
      authority: { runId: input.runId, ownerId: input.executionControl.ownerId },
      userId: input.userId, settings: input.execution, signal,
      ...(coding && input.conversationId ? { steeringConversation: input.conversationId } : {}),
      onContextUsage: coding || input.subagentBudget ? async (usage) => {
        const payload = { event: 'run.context.usage', usage };
        await this.appendAndPublish(await this.createSequencedExecutionEvent(input.runId, payload));
      } : undefined,
      onCompaction: coding || input.subagentBudget
        ? async (state) => {
            const event = await this.createSequencedExecutionEvent(input.runId, {
              event: 'run.context.' + state,
            });
            await this.appendAndPublish(event);
          }
        : undefined,
    });
  }

  private async reconcileWorkspaceActions(input: StartRunInput, signal: AbortSignal): Promise<void> {
    const ownerId = input.executionControl?.ownerId;
    const checkpoint = await this.readExecutionCheckpoint(input);

    if (!ownerId || !checkpoint?.durableExecution || !this.workspaces?.reconcileToolInvocation) return;

    for (const call of checkpoint.toolCalls) {
      if (call.executionStatus !== 'executing') continue;

      const result = await this.workspaces.reconcileToolInvocation({
        userId: input.userId, parentRunId: input.runId, providerToolCallId: call.providerCallId,
        toolName: call.toolName, argumentsJson: JSON.stringify(call.toolArguments),
        abortSignal: signal,
      });

      if (result.status === 'completed') {
        await this.runApprovalService!.recordCheckpointToolCallResults(checkpoint.id, [{
          providerCallId: call.providerCallId, executionStatus: result.executionStatus,
          output: JSON.parse(JSON.stringify(result.output ?? null)),
          ...(result.executionStatus === 'failed' ? { error: 'workspace_command_failed' } : {}),
        }], { runId: input.runId, ownerId });
      }
    }
  }

  private async assertNoUncertainActions(input: StartRunInput): Promise<void> {
    // A safety read must not reopen consumed joins or reset an in-flight coordination claim.
    const checkpoint = await this.readExecutionCheckpoint(input, false);

    if (checkpoint?.durableExecution && checkpoint.toolCalls.some(call => call.executionStatus === 'executing')) {
      throw new RunRecoveryRequiredError();
    }
  }

  private readExecutionCheckpoint(input: StartRunInput, recoverCoordination = true): Promise<RunApprovalCheckpoint | null> {
    const recoverSubagent = recoverCoordination && (input.subagentCoordination || input.subagentBudget) ? true : undefined;
    const authority = input.execution?.durable && input.executionControl?.ownerId
      ? { runId: input.runId, ownerId: input.executionControl.ownerId } : undefined;

    if (!this.runApprovalService) return Promise.resolve(null);

    if (authority) return this.runApprovalService.getActiveCheckpointForRun(input.runId, recoverSubagent, authority);

    return recoverSubagent ? this.runApprovalService.getActiveCheckpointForRun(input.runId, true)
      : this.runApprovalService.getActiveCheckpointForRun(input.runId);
  }

  private async resolveExecutionMedia(
    input: StartRunInput,
    assistantContentPrefix: ContentItem[],
    sealed?: SubagentCompletion,
  ): Promise<Pick<LLMExecutionRequest, "messages" | "approvalResumeCheckpoint" | "assistantContentPrefix"> & {
    subagentJoinObservation?: string;
    teamDecision?: boolean;
    hasDurableContinuation: boolean;
    inputBoundary?: RunExecutionInputBoundary;
  }> {
    if (sealed) return { messages: [], approvalResumeCheckpoint: null, assistantContentPrefix, hasDurableContinuation: true };
    const messages = await Promise.all(input.trimmedMessageHistory.map(async (message) => ({
      ...message,
      content: await this.contentMediaService.resolveContentMedia(
        message.content, 'model_input', input.userId,
        input.videoUnderstanding || input.deferAudio ? 'defer' : message.id !== input.triggerMessageId ? 'history' : undefined,
      ),
    })));
    let checkpoint = await this.readExecutionCheckpoint(input);

    if (input.voice && checkpoint?.kind === 'voice_context' && checkpoint.provider === VOICE_ADMISSION_PROVIDER) {
      if (!input.firstToolProposal || checkpoint.toolCalls.length || checkpoint.continuationDelta.length)
        throw new RunRecoveryRequiredError();

      await this.assertVoiceRunCanRestart(input, false);
      const authority = input.execution?.durable && input.executionControl?.ownerId
        ? { runId: input.runId, ownerId: input.executionControl.ownerId } : undefined;
      await this.runApprovalService!.markCheckpointExecuting(checkpoint.id, authority);
      await this.runApprovalService!.markCheckpointConsumed(checkpoint.id, authority);
      checkpoint = null;
    }

    checkpoint = await this.prepareSubagentJoinObservation(input, checkpoint);
    const inputBoundary = checkpoint?.kind === 'subagent_join' && readSubagentJoinObservation(checkpoint.continuationDelta)
      ? subagentJoinInputBoundary(checkpoint.id, checkpoint.continuationDelta) : undefined;
    const completionJoin = checkpoint?.kind === 'subagent_join' && checkpoint.provider === SUBAGENT_COMPLETION_PROVIDER
      ? readSubagentJoinObservation(checkpoint.continuationDelta) : null;

    if (completionJoin && checkpoint) {
      // No provider tool call exists at this boundary. Resume with canonical task data,
      // never a fabricated tool response or a provider-specific continuation.
      const completed = readSubagentCompletion(completionJoin.continuation);

      messages.push({
        ...completed,
        content: await this.contentMediaService.resolveContentMedia(completed.content, 'model_input', input.userId)
      }, {
        role: 'user', content: [{ type: 'text', text: await this.recoverSubagentObservation(input, completionJoin) ?? completionJoin.observation }],
      });
      await this.consumeSubagentCompletion(input, checkpoint.id, completionJoin.childRunIds);

      return {
        messages,
        approvalResumeCheckpoint: null,
        assistantContentPrefix,
        teamDecision: !!input.agentTeam && completionJoin.childRunIds.length === 0,
        hasDurableContinuation: true,
        inputBoundary
      };
    }

    const approvalResumeCheckpoint = await this.resolveCheckpointMedia(checkpoint, input.userId);
    const join = approvalResumeCheckpoint?.kind === 'subagent_join'
      ? readSubagentJoinObservation(approvalResumeCheckpoint.continuationDelta) : null;

    if (join && approvalResumeCheckpoint) {
      approvalResumeCheckpoint.continuationDelta = join.continuation;
      await this.subagents?.acknowledgeJoinResults(input.runId, input.userId, join.childRunIds);
    }

    // A later tool checkpoint retains provider turns, but not the instructions
    // from a previous join. Rebuild bounded canonical results, including already
    // observed children, so another wait or process replacement cannot erase them.
    const subagentJoinObservation = approvalResumeCheckpoint
      ? await this.recoverSubagentObservation(input, join) : undefined;

    return {
      messages,
      approvalResumeCheckpoint,
      assistantContentPrefix,
      subagentJoinObservation,
      teamDecision: !!input.agentTeam && join?.childRunIds.length === 0,
      inputBoundary,
      hasDurableContinuation: !!approvalResumeCheckpoint,
    };
  }

  private async recoverSubagentObservation(input: StartRunInput, join: {
    observation: string; childRunIds: string[];
  } | null): Promise<string | undefined> {
    const historical = input.subagentCoordination
      ? await this.subagents?.getJoinObservation(input.runId, input.userId, undefined, {
        includeObserved: true,
        ...(join ? { maxObservationLength: Math.max(0, 262_144 - join.observation.length - 1) } : {}),
        ...(join ? { excludeChildRunIds: join.childRunIds } : {}),
      }) : undefined;

    return [historical, join?.observation].filter(Boolean).join('\n') || undefined;
  }

  private async consumeSubagentCompletion(input: StartRunInput, checkpointId: string, childRunIds: string[]): Promise<void> {
    const authority = input.execution?.durable && input.executionControl?.ownerId
      ? { runId: input.runId, ownerId: input.executionControl.ownerId } : undefined;

    if (authority) await this.runApprovalService?.markCheckpointExecuting(checkpointId, authority);
    else await this.runApprovalService?.markCheckpointExecuting(checkpointId);

    await this.subagents?.acknowledgeJoinResults(input.runId, input.userId, childRunIds);

    if (authority) await this.runApprovalService?.markCheckpointConsumed(checkpointId, authority);
    else await this.runApprovalService?.markCheckpointConsumed(checkpointId);
  }

  private async prepareSubagentJoinObservation(input: StartRunInput, checkpoint: RunApprovalCheckpoint | null): Promise<RunApprovalCheckpoint | null> {
    if (checkpoint?.kind !== 'subagent_join' || readSubagentJoinObservation(checkpoint.continuationDelta))
      return checkpoint;

    if (!this.subagents || !this.runApprovalService)
      throw new Error('Subagent join coordinator is unavailable');

    const childRunIds = await this.subagents.getOutstandingChildRunIds(input.runId, input.userId);
    const snapshot = await this.subagents.getJoinSnapshot(input.runId, input.userId);
    const observation = snapshot.observation
      + (await this.subagents.getProgressObservation?.(input.runId, input.userId, childRunIds,
        `join:${checkpoint.id}:${checkpoint.updatedAt.toISOString()}`) ?? '');
    // A child may settle while the observation is persisted or recovered. Acknowledge only
    // results already present in this snapshot, never its newly completed siblings.
    const outstanding = new Set(childRunIds);
    const deliveredChildRunIds = snapshot.completedChildRunIds.filter(id => outstanding.has(id));
    const authority = input.execution?.durable && input.executionControl?.ownerId
      ? { runId: input.runId, ownerId: input.executionControl.ownerId } : undefined;

    return authority
      ? this.runApprovalService.recordSubagentJoinObservation(checkpoint.id, observation, deliveredChildRunIds, authority)
      : this.runApprovalService.recordSubagentJoinObservation(checkpoint.id, observation, deliveredChildRunIds);
  }

  private async resolveCheckpointMedia(checkpoint: RunApprovalCheckpoint | null, userId: string): Promise<RunApprovalCheckpoint | null> {
    if (!checkpoint) return null;

    if (!checkpoint.durableExecution) {
      return await this.contentMediaService.resolveStructuredMedia(checkpoint, 'model_input', userId) as RunApprovalCheckpoint;
    }

    // Verify canonical argument identities before resolving their media at dispatch.
    return {
      ...checkpoint,
      continuationDelta: await this.contentMediaService.resolveStructuredMedia(
        checkpoint.continuationDelta, 'model_input', userId,
      ) as typeof checkpoint.continuationDelta,
    };
  }

  private async publishSealedCompletion(run: Run, completion: SubagentCompletion): Promise<void> {
    const existing = this.runEventRepository.findById
      ? await this.runEventRepository.findById(run.id, completion.eventId)
      : (await this.runEventRepository.list(run.id)).find(event => event.id === completion.eventId);
    if (existing) return;
    const event = await this.createSequencedExecutionEvent(run.id, { event: 'message.completed' });
    event.id = completion.eventId;
    event.payload = { event: 'message.completed', type: 'message.completed', message: completion.message };
    await this.appendAndPublish(event, run);
  }

  private async storeRunEventMedia(event: Omit<RunEvent, 'sequence'> & { sequence?: number }, run: Run): Promise<void> {
    if (!event.payload || typeof event.payload !== "object")
      return;

    const payload = event.payload as Record<string, any>;
    // Approval media must be prepared before the transaction allocates its sequence.
    const eventScope = `events/${event.sequence ?? event.id}`;

    if (payload.message?.content && Array.isArray(payload.message.content)) {
      payload.message = {
        ...payload.message,
        content: await this.contentMediaService.storeContentMedia(payload.message.content, {
          userId: run.userId,
          conversationId: run.conversationId,
          runId: run.id,
          messageId: payload.message.id,
          scope: event.type === "message.completed"
            ? `messages/${payload.message.id ?? "assistant"}`
            : `${eventScope}/message`,
        }),
      };
    }

    if (payload.toolInvocation && typeof payload.toolInvocation === "object") {
      payload.toolInvocation = {
        ...payload.toolInvocation,
        displayArguments: await this.contentMediaService.storeDisplayMedia(
          payload.toolInvocation.displayArguments,
          {
            userId: run.userId,
            conversationId: run.conversationId,
            runId: run.id,
            scope: `${eventScope}/tool-arguments`,
            required: false,
          },
        ),
        displayResult: await this.contentMediaService.storeDisplayMedia(
          payload.toolInvocation.displayResult,
          {
            userId: run.userId,
            conversationId: run.conversationId,
            runId: run.id,
            scope: `${eventScope}/tool-result`,
            required: false,
          },
        ),
      };
    }

    event.payload = await this.contentMediaService.storeStructuredMedia(payload, {
      userId: run.userId,
      conversationId: run.conversationId,
      runId: run.id,
      scope: `${eventScope}/structured`,
      required: false,
    });
  }

  private async resolvePersistedAssistantMessage(
    run: Run,
    conversationId: string,
    conversation: Conversation | undefined,
    assistantMessage: Message<MessageContentInput> | null,
    voice?: StartRunInput['voice'],
    workingContextMessageIds?: readonly string[],
    authority?: RunExecutionAuthority,
  ): Promise<Message | null> {
    const step = <T>(name: string, operation: () => Promise<T>) =>
      measureLatency(this.loggerService, 'run.result.' + name, { runId: run.id }, operation);
    const resultMessageId = this.getResultMessageId(run.id);
    const existingMessage = await step('loadMessage', () => this.messageRepository.getMessage(resultMessageId));

    if (existingMessage) {
      await step('recordActivity', () => this.conversationActivityService.recordMessageActivity(
        existingMessage,
        this.getResultConversationActivityType(run),
        conversation
          ? {
            userId: run.userId,
            conversation,
          }
          : {
            userId: run.userId,
          },
      ));

      return existingMessage;
    }

    if (!assistantMessage) {
      return null;
    }

    const canonicalAssistantMessage: Message<ContentItem> = {
      ...assistantMessage,
      id: resultMessageId,
      role: "assistant",
      timestamp: assistantMessage.timestamp ?? new Date(),
      conversationId,
      ...(voice ? { voice: { ...voice, kind: 'task_result' as const } } : {}),
      content: await this.contentMediaService.storeContentMedia(assistantMessage.content, {
        userId: run.userId,
        conversationId,
        runId: run.id,
        messageId: resultMessageId,
        scope: "result",
      }),
    };

    // Only accepted retrieval evidence can supply provenance on a saved answer.
    delete canonicalAssistantMessage.webSources;
    delete canonicalAssistantMessage.conversationSources;

    const answerText = canonicalAssistantMessage.content
      .flatMap(item => item.type === 'text' ? [item.text] : [])
      .join('\n');
    const webSources = await this.webRetrieval?.assembleSources(
      { userId: run.userId, conversationId, runId: run.id },
      answerText,
      workingContextMessageIds,
    );

    if (webSources) {
      canonicalAssistantMessage.webSources = webSources;
    }

    try {
      const persistedAssistantMessage = await step('saveMessage', () => authority
        ? this.messageRepository.save(canonicalAssistantMessage, authority)
        : this.messageRepository.save(canonicalAssistantMessage));

      await step('invalidateContext', () => this.conversationContextService.invalidate(run.userId, conversationId));
      await step('recordActivity', () => this.conversationActivityService.recordMessageActivity(
        persistedAssistantMessage,
        this.getResultConversationActivityType(run),
        conversation
          ? {
            userId: run.userId,
            conversation,
          }
          : {
            userId: run.userId,
          },
      ));

      return persistedAssistantMessage;
    } catch (error: any) {
      if (!this.isUniqueConstraintError(error)) {
        throw error;
      }

      const persistedMessage = await step('loadMessage', () => this.messageRepository.getMessage(resultMessageId));

      if (persistedMessage) {
        await step('recordActivity', () => this.conversationActivityService.recordMessageActivity(
          persistedMessage,
          this.getResultConversationActivityType(run),
          conversation
            ? {
              userId: run.userId,
              conversation,
            }
            : {
              userId: run.userId,
            },
        ));

        return persistedMessage;
      }

      throw error;
    }
  }

  private toIntermediateContentItems(message: Message<MessageContentInput>): IntermediateTextContentItem[] {
    const intermediateContent: IntermediateTextContentItem[] = [];

    for (const item of message.content) {
      if ((item.type !== "text" && item.type !== "intermediate_text") || !item.text.trim()) {
        continue;
      }

      intermediateContent.push({
        type: "intermediate_text",
        ...(item.contentItemId ? { contentItemId: item.contentItemId } : {}),
        text: item.text,
      });
    }

    return intermediateContent;
  }

  private async getRecoveredAssistantContentPrefix(run: Run): Promise<ContentItem[]> {
    try {
      const partialMessage = (await this.runRecoverySnapshotService.getSnapshot(run)).partialMessage;

      return (partialMessage?.contentItems ?? []).map((item) => {
        if (item.type !== "text") {
          return item;
        }

        // Text emitted before an approval pause is progress for a tool turn, not
        // the terminal answer. Preserve it durably without replaying it as future
        // provider conversation history.
        return {
          ...item,
          type: "intermediate_text" as const,
        };
      });
    } catch (error) {
      this.loggerService.warn("[NativeRunEngine] Failed to recover assistant content prefix; continuing without it", {
        runId: run.id,
        error: error instanceof Error ? error.message : String(error),
      });

      return [];
    }
  }

  private withAssistantContentPrefix(
    message: Message<MessageContentInput>,
    contentPrefix: ContentItem[],
  ): Message<MessageContentInput> {
    if (contentPrefix.length === 0) {
      return message;
    }

    return {
      ...message,
      content: mergeAssistantDisplayContentPrefix(message.content, contentPrefix),
    };
  }

  private async refreshToolInvocationPrefix(runId: string, contentPrefix: ContentItem[]): Promise<ContentItem[]> {
    const invocations = await this.toolInvocationRepository.getByRunId(runId);
    // Explicit parent progress is persisted outside the provider generator. Recover it
    // into the final message without turning it into another terminal answer.
    const progressEvents = invocations.some(item => item.functionName === 'subagent_update')
      ? await this.runEventRepository.list(runId) : [];

    for (const event of progressEvents) {
      if (event.type !== 'message.intermediate.delta' || !event.payload || typeof event.payload !== 'object') continue;

      const payload = event.payload as { contentItemId?: string; text?: string };

      if (!payload.contentItemId?.startsWith('subagent_update_') || !payload.text) continue;

      if (!contentPrefix.some(item => item.contentItemId === payload.contentItemId))
        contentPrefix.push({ type: 'intermediate_text', contentItemId: payload.contentItemId, text: payload.text });
    }
    // Lifecycle events can be published outside the provider generator while a tool is awaited.
    for (const invocation of invocations) {
      contentPrefix = this.upsertToolInvocationContentItem(contentPrefix, toToolInvocationContentItem(invocation));
    }

    return contentPrefix;
  }

  private upsertToolInvocationContentItem(contentPrefix: ContentItem[], contentItem: ContentItem): ContentItem[] {
    if (contentItem.type !== "tool_invocation") {
      return contentPrefix;
    }

    const index = contentPrefix.findIndex((item) => (
      item.type === "tool_invocation" && item.toolInvocationId === contentItem.toolInvocationId
    ));

    if (index < 0) {
      return [...contentPrefix, contentItem];
    }

    return contentPrefix.map((item, itemIndex) => itemIndex === index && item.type === 'tool_invocation'
      ? mergeToolInvocationContent(item, contentItem)
      : item);
  }

  private getResultConversationActivityType(run: Run) {
    return run.origin === 'schedule' ? 'scheduled_task_message' : 'assistant_message';
  }

  private getResultMessageId(runId: string): string {
    return uuidv5(runId, NativeRunEngine.RESULT_MESSAGE_NAMESPACE);
  }

  private isTerminalStatus(status: RunStatus): boolean {
    return ["completed", "failed", "cancelled"].includes(status);
  }

  private isUniqueConstraintError(error: any): boolean {
    const code = error?.cause?.code || error?.code;

    return code === "23505" || code === "SQLITE_CONSTRAINT";
  }

  private async createSequencedExecutionEvent(
    runId: string,
    payload: { event?: string; type?: string; delta?: string },
  ): Promise<RunEvent> {
    const eventType = payload.event || payload.type || "unknown";
    const sequenceRequestedAt = Date.now();
    const sequence = await this.runEventSequenceGenerator.next(runId);
    const sequenceAllocatedAt = Date.now();
    const runEvent: RunEvent = {
      id: uuidv4(),
      runId,
      sequence,
      type: eventType,
      payload,
      createdAt: new Date(sequenceAllocatedAt),
    };

    if (!eventType.endsWith(".delta")) {
      this.loggerService.debug("[NativeRunEngine] Streaming event", {
        runId,
        sequence,
        type: eventType,
      });
    }

    this.streamObservabilityRecorder.observe({
      runId,
      sequence,
      eventType,
      stage: "sequence_allocation",
      source: "worker",
      durationMs: sequenceAllocatedAt - sequenceRequestedAt,
      bytes: typeof payload.delta === "string" ? Buffer.byteLength(payload.delta) : undefined,
    });

    return runEvent;
  }

  private accumulatePendingAssistantText(
    pendingText: Map<string, string>,
    eventType: string,
    event: unknown,
  ): void {
    if (!event || typeof event !== "object") {
      return;
    }

    const eventPayload = event as { contentItemId?: unknown; delta?: unknown };

    if (eventType !== "message.delta" || typeof eventPayload.delta !== "string" || !eventPayload.delta) {
      return;
    }

    const contentItemId = typeof eventPayload.contentItemId === "string" && eventPayload.contentItemId
      ? eventPayload.contentItemId
      : "gaia_text_1";

    pendingText.set(contentItemId, `${pendingText.get(contentItemId) ?? ""}${eventPayload.delta}`);
  }

  private consumePendingAssistantText(
    pendingText: Map<string, string>,
  ): IntermediateTextContentItem[] {
    const content = Array.from(pendingText, ([contentItemId, text]) => ({
      type: "intermediate_text" as const,
      contentItemId,
      text,
    })).filter((item) => item.text.trim());

    pendingText.clear();

    return content;
  }

  private removeCompletedPendingAssistantText(
    pendingText: Map<string, string>,
    completedContent: readonly IntermediateTextContentItem[],
  ): void {
    for (const item of completedContent) {
      if (item.contentItemId) {
        pendingText.delete(item.contentItemId);
      }
    }
  }

  private async appendAndPublish(event: RunEvent, run?: Run): Promise<void> {
    if (this.shouldUseSpeculativeLiveLane(event)) {
      const publishStartedAt = Date.now();

      await this.runLiveEventBuffer.add(event);
      await this.runEventBus.publish(event);

      this.streamObservabilityRecorder.observe({
        runId: event.runId,
        sequence: event.sequence,
        eventType: event.type,
        stage: "live_event_publish",
        source: "worker",
        durationMs: Date.now() - publishStartedAt,
      });
      this.completeStreamObservability(event);
      this.enqueueDurableAppend(event, run, Date.now());

      return;
    }

    const publishStartedAt = Date.now();

    await this.flushDurableAppends(event.runId);

    const appendStartedAt = Date.now();

    await this.runEventRepository.append(event);
    await this.publishAppendedEvent(event, run, publishStartedAt, appendStartedAt);
  }

  private async publishAppendedEvent(
    event: RunEvent, run: Run | undefined, publishStartedAt: number, appendStartedAt: number,
  ): Promise<void> {
    const appendCompletedAt = Date.now();

    this.runEventTimingTracker.recordAppendCompleted(
      event.runId,
      event.sequence,
      appendCompletedAt,
    );
    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "durable_append",
      source: "worker",
      durationMs: appendCompletedAt - appendStartedAt,
    });

    if (run) {
      this.enqueueProjectionUpdate(run, event);
    }

    await this.runEventBus.publish(event);

    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "live_event_publish",
      source: "worker",
      durationMs: Date.now() - publishStartedAt,
    });
    this.completeStreamObservability(event);
  }

  private shouldUseSpeculativeLiveLane(event: RunEvent): boolean {
    return this.shouldDeferProjectionUpdate(event);
  }

  private completeStreamObservability(event: RunEvent): void {
    const outcome = getRunStreamTerminalOutcome(event.type);

    if (outcome)
      this.streamObservabilityRecorder.complete(event.runId, outcome);
  }

  private enqueueDurableAppend(event: RunEvent, run?: Run, livePublishedAt?: number): void {
    const queue = this.durableAppendQueues.get(event.runId) ?? [];

    queue.push({ event, run, livePublishedAt });
    this.durableAppendQueues.set(event.runId, queue);
    this.startDurableAppendDrain(event.runId);
  }

  private startDurableAppendDrain(runId: string): void {
    if (this.durableAppendChains.has(runId) || this.durableAppendFailures.has(runId)) {
      return;
    }

    const drain = this.drainDurableAppends(runId);

    this.durableAppendChains.set(runId, drain);

    void drain.then(
      () => this.finishDurableAppendDrain(runId, drain),
      (error: any) => {
        this.durableAppendFailures.set(runId, error);
        this.finishDurableAppendDrain(runId, drain);
        this.loggerService.error("[NativeRunEngine] Deferred run event persistence failed", {
          runId,
          error: error?.message || String(error),
        });
      },
    );
  }

  private finishDurableAppendDrain(runId: string, drain: Promise<void>): void {
    if (this.durableAppendChains.get(runId) === drain) {
      this.durableAppendChains.delete(runId);
    }

    const queue = this.durableAppendQueues.get(runId);

    if (!queue?.length) {
      this.durableAppendQueues.delete(runId);

      return;
    }

    this.startDurableAppendDrain(runId);
  }

  private async drainDurableAppends(runId: string): Promise<void> {
    while (true) {
      const queue = this.durableAppendQueues.get(runId);

      if (!queue?.length) {
        return;
      }

      const batch = queue.splice(0, NativeRunEngine.MAX_DURABLE_APPEND_BATCH_SIZE);
      const appendStartedAt = Date.now();

      try {
        await this.runEventRepository.appendMany(batch.map(({ event }) => event));
      } catch (cause) {
        throw new Error("Run event persistence failed", { cause });
      }

      const appendCompletedAt = Date.now();

      for (const pending of batch) {
        this.recordDurableAppend(pending, appendStartedAt, appendCompletedAt);
      }
    }
  }

  private recordDurableAppend(
    pending: PendingDurableRunEventAppend,
    appendStartedAt: number,
    appendCompletedAt: number,
  ): void {
    const { event, run, livePublishedAt } = pending;

    this.runEventTimingTracker.recordAppendCompleted(event.runId, event.sequence, appendCompletedAt);

    if (livePublishedAt !== undefined) {
      this.metricsService.recordHistogram(
        "run_event_live_publish_to_durable_append_ms",
        Math.max(0, appendCompletedAt - livePublishedAt),
        {
          event_type: event.type,
          engine_type: run?.engineType ?? "unknown",
          delivery_lane: "speculative_live",
        },
      );
    }

    this.enqueueLiveBufferAcknowledge(event.runId, event.sequence);
    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "durable_append",
      source: "worker",
      durationMs: appendCompletedAt - appendStartedAt,
    });

    if (run) {
      this.enqueueProjectionUpdate(run, event);
    }
  }

  private async flushDurableAppends(runId: string): Promise<void> {
    while (true) {
      const failure = this.durableAppendFailures.get(runId);

      if (failure) {
        this.durableAppendFailures.delete(runId);
        this.durableAppendQueues.delete(runId);

        throw failure;
      }

      const pending = this.durableAppendChains.get(runId);

      if (pending) {
        try {
          await pending;
        } catch (error) {
          this.durableAppendFailures.delete(runId);
          this.durableAppendQueues.delete(runId);

          throw error;
        }

        continue;
      }

      const queue = this.durableAppendQueues.get(runId);

      if (!queue?.length) {
        this.durableAppendQueues.delete(runId);

        return;
      }

      this.startDurableAppendDrain(runId);
    }
  }

  private enqueueLiveBufferAcknowledge(runId: string, sequence: number): void {
    void this.runLiveEventBuffer.acknowledgePersisted(runId, sequence).catch((error: any) => {
      this.loggerService.warn("[NativeRunEngine] Failed to acknowledge persisted live run event buffer entry", {
        runId,
        sequence,
        error: error?.message || String(error),
      });
    });
  }

  private shouldDeferProjectionUpdate(event: RunEvent): boolean {
    return (
      event.type === "message.delta" ||
      event.type === "message.intermediate.delta" ||
      event.type === "message.reasoning_text.delta"
    );
  }

  private enqueueProjectionUpdate(run: Run, event: RunEvent): void {
    const currentChain = this.projectionUpdateChains.get(run.id) ?? Promise.resolve();
    const nextChain = currentChain
      .catch(() => undefined)
      .then(() => this.runRecoveryProjectionService.applyEvent(run, event));

    this.projectionUpdateChains.set(run.id, nextChain);

    void nextChain.finally(() => {
      if (this.projectionUpdateChains.get(run.id) === nextChain) {
        this.projectionUpdateChains.delete(run.id);
      }
    });
  }

}
