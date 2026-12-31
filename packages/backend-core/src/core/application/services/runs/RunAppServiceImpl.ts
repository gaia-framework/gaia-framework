import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import { contextCounts, withinRun } from '../../../../shared/utils/diagnostics/RunOperations.js';
import type { RunDiagnosticSink } from '../../../domain/ports/services/runs/RunDiagnosticSink.js';
import type { RunTraceContext } from '../../../domain/ports/services/runs/RunTraceContext.js';
import { prepareMemoryRange } from '../../../domain/ports/services/RunMemoryContext.js';
import { sourceText } from '../../../domain/services/memory/MemorySourceText.js';
import { projectPendingRunApprovalForDelivery } from '../../../domain/services/runs/RunApprovalDeliveryProjection.js';
import { projectMessageContentForDelivery } from '../../../domain/services/messages/MessageContentDeliveryProjection.js';
import { projectRunEventForDelivery, projectRunRecoveryForDelivery } from '../../../domain/services/runs/RunEventDeliveryProjection.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import type {
  SubagentDispatchLease,
  ExtendSubagentBudgetInput,
  SubagentRepository,
} from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import { SubagentPolicyResolver } from '../../policies/subagents/SubagentPolicyResolver.js';
import { teamGuidance } from '../subagents/AgentTeamGuidance.js';
import { isSubagentTool, coordinationTools, TEAM_WORKSPACE_TOOLS, TEAM_PEER_TOOLS } from '../../../domain/models/subagents/DelegationSettings.js';
import type { ToolSelectionCatalog } from '../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { failedClarificationAnswer } from '../voice/session/VoiceClarificationAnswer.js';
import { storedRunRecoveryExplanation } from '../../../domain/errors/RunRecoveryExplanation.js';
import { approvalDecisionEvent, type RunToolCallExecutionResult, type RunApprovalCheckpoint, type PendingRunApproval } from '../../../domain/models/runs/RunApproval.js';
import { measureLatency, observeLatency } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject, injectable, optional } from "inversify";
import { decideFirstVoiceTool, voicePlanningContextHash } from '../voice/runs/VoiceFirstToolDecision.js';
import { isLaterVoiceAcknowledgment, voiceProposalHash } from '../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { VoiceSessionRecord, VoiceTranscriptEntry } from '../../../domain/models/voice/VoiceSession.js';
import type { ToolAvailabilityService } from '../../../domain/ports/services/tools/ToolAvailabilityService.js';
import { ConfigService } from '@gaia-framework/config';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { ComputerAppService } from '../../../../shared/application/services/computers/ComputerAppService.js';
import type { ResolvedRunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { RunExecutionPolicy } from './ResolveRunExecutionSettings.js';
import { captureRunExecutionSettings } from './CaptureRunExecutionSettings.js';
import type { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';
import type { LLMProvider } from '../../../domain/ports/ai/llm/LLMProvider.js';
import type { RunContinuationRepository } from '../../../domain/ports/repositories/runs/RunContinuationRepository.js';
import type { RunExecutionStatusDto } from '../../dtos/runs/RunExecutionStatusDto.js';
import { overlayLiveRunRecovery } from '../../../domain/services/runs/OverlayLiveRunRecovery.js';
import type { RunToolInvocationLifecycle } from '../../../domain/services/runs/RunToolInvocationLifecycle.js';
import { RunAppService } from "./RunAppService.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { latestRunEventSequence, type RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { ConversationRepository } from "../../../domain/ports/repositories/conversations/ConversationRepository.js";
import { Run } from "../../../domain/models/runs/Run.js";
import type { ConversationRecallCanonicalRepository } from '../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js';
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import { v4 as uuidv4 } from "uuid";
import {
  automationChildRunId, automationRunOrigin, isMatchingAutomationRun,
  type AutomationRunIdentity, type WatcherRunIdentity, type WorkflowRunIdentity,
} from "./AutomationRunIdentity.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { Message, MessageContentInput } from "../../../domain/models/messages/Message.js";
import { MessageMapper } from "../../mappers/index.js";
import { RunEngine } from "../../../domain/services/runs/RunEngine.js";
import { RunOrchestrator } from "../../../domain/services/runs/RunOrchestrator.js";
import type { RunProcessingLeaseService } from '../../../domain/services/runs/RunProcessingLeaseService.js';
import { RunExecutionPolicyConflict, type RunExecutionPolicyExtension, type RunExecutionPolicyRepository } from '../../../domain/ports/repositories/runs/RunExecutionPolicyRepository.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import type { ToolInvocationRepository } from '../../../domain/ports/repositories/tools/ToolInvocationRepository.js';
import { CreateRunRequestDto } from "../../dtos/runs/CreateRunRequestDto.js";
import type { CreateVoiceRunRequest } from '../../dtos/runs/CreateVoiceRunRequest.js';
import { applyVoiceRunScope } from '../voice/runs/VoiceRunInstructionPolicy.js';
import { bindCorrectedToolAnswer, voiceRunReconciliation } from '../voice/runs/VoiceRunReconciliation.js';
import type { VoiceToolOperationRepository } from '../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';
import type { VoiceRunGuard } from '../../../domain/ports/services/runs/VoiceRunGuard.js';
import { VoiceContextSuspended } from '../../../domain/errors/VoiceContextSuspended.js';
import type { VoiceSessionRepository } from '../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import { LLMSettingsMapper } from "../../mappers/llms/LLMSettingsMapper.js";
import { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import { resolveVideoUnderstanding } from './VideoUnderstandingPolicy.js';
import { assertAttachmentLimits, assertRecordingSupport, hasChatAttachment, hasRecording, projectMediaHistory } from '../../../domain/services/chat/ChatMediaInputPolicy.js';
import { projectConversationHistory } from '../../../domain/services/chat/ConversationHistoryProjection.js';
import { isImageEditingToolName } from '../../../domain/services/media/ImageReferencePolicy.js';
import type { ImageEditingAppService } from '../media/ImageEditingAppService.js';
import { ImageEditingError, type ImageEditSelection } from '../../../domain/models/images/ImageEditing.js';
import { codeTaskGuidance } from '../../../domain/services/runs/CodeTaskGuidance.js';
import { freshChatGuidance, isMemoryToolReference, onRequestGuidance } from '../../../domain/services/memory/FreshChatPolicy.js';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { supportsPaintedImageEditing } from '../../../domain/services/runs/RunToolApprovalProviderCapability.js';
import { admissionContextWindow, type ModelService } from "../../../domain/services/models/ModelService.js";
import { PromptsAppService } from "../prompts/PromptsAppService.js";
import { ConversationContextService } from "../../../domain/services/index.js";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";
import { RunEventBus } from "../../../domain/services/runs/RunEventBus.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { RunIntakePolicy } from "../../../domain/services/runs/RunIntakePolicy.js";
import { AssistantService } from "../../../domain/services/assistants/AssistantService.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";
import { ConversationReadStateService } from "../../../domain/services/conversations/ConversationReadStateService.js";
import { RunLiveEventBuffer } from "../../../domain/services/runs/RunLiveEventBuffer.js";
import { Conversation } from "../../../domain/models/conversation/Conversation.js";
import { Assistant } from "../../../domain/models/assistants/Assistant.js";
import { ToolReference } from "../../../domain/models/tools/ToolReference.js";
import { inheritedToolSelection } from "../../../domain/services/tools/InheritedToolSelection.js";
import { RunRecoverySnapshotService } from "../../../domain/services/runs/RunRecoverySnapshotService.js";
import type { RunRecoverySnapshot } from "../../../domain/models/runs/RunRecoverySnapshot.js";
import { RunApprovalDecisionAuditInput, RunApprovalService } from "../../../domain/services/runs/RunApprovalService.js";
import { RunRecoveryProjectionService } from "../../../domain/services/runs/RunRecoveryProjectionService.js";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { ToolApprovalNotificationService } from "../../../../shared/application/services/notifications/ToolApprovalNotificationService.js";
import { MemoryContextAppService } from "../memory/MemoryContextAppService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import type { WebRetrievalService } from '../../../domain/ports/services/WebRetrievalService.js';
import {
  classifyAIExecutionFailure,
  classifyStoredAIExecutionFailure,
  createAIExecutionFailure,
} from "../../../domain/errors/AIExecutionFailure.js";

type VoiceRunAdmission = { admission: CreateVoiceRunRequest; trigger: Message; repair?: boolean };

function attachSelectionToTrigger(message: Message, selection?: ImageEditSelection): Message {
  if (!selection) return message;
  const index = message.content.findIndex(item => item.type === 'image');
  const image = message.content[index];
  if (image?.type !== 'image' || image.mediaId !== selection.maskSourceMediaId) {
    throw new AppError(422, 'The painted selection must match the first attached image.', { code: 'image_edit_mask_source_mismatch' });
  }
  return { ...message, content: message.content.map((item, i) => i === index ? { ...image, editMaskMediaId: selection.maskMediaId } : item) };
}

function matchVoiceProposal(voice: VoiceRunAdmission | undefined, runId: string, trigger: Message,
  context: Parameters<typeof voicePlanningContextHash>[0]) {
  if (!voice || voice.repair || typeof voice.admission.acceptedInput !== 'string') return;
  const proposal = voice.admission.firstToolProposal;
  if (proposal?.runId !== runId || proposal.messageId !== trigger.id || proposal.contextRevision !== voice.admission.contextRevision) return;
  if (proposal.sourceHash !== voiceProposalHash(voice.admission.acceptedInput.trim())) return;
  if (proposal.contextHash === voicePlanningContextHash(context)) return proposal;
}

function matchesShadowSession(session: VoiceSessionRecord, input: CreateVoiceRunRequest) {
  const models = session.backendModels;
  return session.status === 'active' && session.epoch === 1 && session.delegationMode !== 'responses'
    && session.userId === input.userId && session.sessionId === input.sessionId
    && session.conversationId === input.conversationId && session.contextRevision === input.contextRevision
    && models?.run === input.model && models?.intent === input.model && models?.runReasoningEffort === input.reasoningEffort
    && (!models?.intentReasoningEffort || models.intentReasoningEffort === input.reasoningEffort)
    && (session.supportsSubagents === true) === (input.supportsSubagents === true)
    && JSON.stringify(session.tools) === JSON.stringify(input.tools);
}

function matchesSpokenEntry(session: VoiceSessionRecord, entry: VoiceTranscriptEntry | undefined, message: Message) {
  return entry && entry.sessionId === session.sessionId && entry.epoch === session.epoch && entry.speaker === message.role
    && message.conversationId === session.conversationId && message.voice?.kind === 'spoken' && message.voice.sessionId === session.sessionId
    && message.realtime?.source?.sessionId === session.sessionId && message.realtime.source.entryId === entry.id
    && message.content.length === 1 && message.content[0].type === 'text' && message.content[0].text === entry.text;
}

@injectable()
export class RunAppServiceImpl implements RunAppService {
  constructor(
    @inject(CoreTypes.RunRepository) private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunEventRepository) private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly runExecutionSnapshotRepository: RunExecutionSnapshotRepository,
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationRepository) private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.ConversationReadStateService)
    private readonly conversationReadStateService: ConversationReadStateService,
    @inject(CoreTypes.RunEngine) private readonly runEngine: RunEngine,
    @inject(CoreTypes.RunOrchestrator) private readonly runOrchestrator: RunOrchestrator,
    @inject(CoreTypes.ModelService) private readonly modelService: ModelService,
    @inject(CoreTypes.InstructionResolver) private readonly instructionResolver: InstructionResolver,
    @inject(CoreTypes.PromptsAppService) private readonly promptsAppService: PromptsAppService,
    @inject(CoreTypes.MessageContextService) private readonly messageContextService: MessageContextService,
    @inject(CoreTypes.ConversationContextService) private readonly conversationContextService: ConversationContextService,
    @inject(CoreTypes.MemoryContextAppService) private readonly memoryContextAppService: MemoryContextAppService,
    @inject(CoreTypes.AssistantService) private readonly assistantService: AssistantService,
    @inject(CoreTypes.RunEventBus) private readonly runEventBus: RunEventBus,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunEventSequenceGenerator) private readonly runEventSequenceGenerator: RunEventSequenceGenerator,
    @inject(CoreTypes.RunIntakePolicy) private readonly runIntakePolicy: RunIntakePolicy,
    @inject(CoreTypes.RunRecoverySnapshotService) private readonly runRecoverySnapshotService: RunRecoverySnapshotService,
    @inject(CoreTypes.RunRecoveryProjectionService) private readonly runRecoveryProjectionService: RunRecoveryProjectionService,
    @inject(CoreTypes.RunLiveEventBuffer) private readonly runLiveEventBuffer: RunLiveEventBuffer,
    @inject(SharedTypes.ToolApprovalNotificationService)
    private readonly toolApprovalNotificationService: ToolApprovalNotificationService,
    @inject(CoreTypes.RunApprovalService) private readonly runApprovalService?: RunApprovalService,
    @inject(CoreTypes.RunToolInvocationLifecycle) @optional()
    private readonly invocationLifecycle?: RunToolInvocationLifecycle,
    @inject(CoreTypes.VoiceRunGuard) @optional() private readonly voiceGuard?: VoiceRunGuard,
    @inject(CoreTypes.VoiceSessionRepository) @optional() private readonly voiceSessions?: VoiceSessionRepository,
    @inject(CoreTypes.VoiceToolOperationRepository) @optional() private readonly voiceOperations?: VoiceToolOperationRepository,
    @inject(CoreTypes.ConfigService) @optional() private readonly executionConfig?: ConfigService,
    @inject(SharedTypes.WorkspaceRunAppService) @optional() private readonly workspaceRuns?: WorkspaceRunAppService,
    @inject(CoreTypes.LLMProviderRegistry) @optional() private readonly executionProviders?: LLMProviderRegistry,
    @inject(CoreTypes.RunContinuationRepository) @optional() private readonly continuations?: RunContinuationRepository,
    @inject(CoreTypes.RunProcessingLeaseService) @optional() private readonly processingLeases?: RunProcessingLeaseService,
    @inject(CoreTypes.WebRetrievalService) @optional() private readonly webRetrieval?: WebRetrievalService,
    @inject(CoreTypes.ToolSelectionCatalog) @optional() private readonly toolCatalog?: ToolSelectionCatalog,
    @inject(CoreTypes.SubagentPolicyResolver) @optional() private readonly subagentPolicy?: SubagentPolicyResolver,
    @inject(CoreTypes.RunExecutionPolicyRepository) @optional() private readonly executionPolicies?: RunExecutionPolicyRepository,
    @inject(CoreTypes.SubagentRepository) @optional() private readonly sharedBudgets?: SubagentRepository,
    @inject(CoreTypes.ToolInvocationRepository) @optional() private readonly recordedInvocations?: ToolInvocationRepository,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
    @inject(CoreTypes.ToolAvailabilityService) @optional() private readonly toolAvailability?: ToolAvailabilityService,
    @inject(SharedTypes.ComputerAppService) @optional() private readonly computers?: ComputerAppService,
    @inject(CoreTypes.ImageEditingAppService) @optional() private readonly imageEditing?: ImageEditingAppService,
    @inject(CoreTypes.RunTraceContext) @optional() private readonly traces?: RunTraceContext,
    @inject(CoreTypes.RunDiagnosticSink) @optional() private readonly diagnostics?: RunDiagnosticSink,
    @inject(CoreTypes.ConversationRecallCanonicalRepository) @optional()
    private readonly recall?: ConversationRecallCanonicalRepository,
  ) {}


  createWatcherRun(dto: CreateRunRequestDto, identity: WatcherRunIdentity) {
    return this.createAutomationRun(dto, identity);
  }

  createWorkflowRun(dto: CreateRunRequestDto, identity: WorkflowRunIdentity) {
    return this.createAutomationRun(dto, identity);
  }

  private async createAutomationRun(dto: CreateRunRequestDto, identity: AutomationRunIdentity) {
    const runId = automationChildRunId(dto.userId, identity);
    const existing = await this.runRepository.getById(runId);

    if (!existing) return this.createRunFromInput(dto, undefined, { ...identity, runId });

    if (existing.userId !== dto.userId || existing.conversationId !== dto.conversationId ||
        !isMatchingAutomationRun(existing, identity)) {
      throw new Error('Automation Run identity conflict');
    }

    if (existing.status === 'queued' && !existing.engineExecutionId && !existing.statusDetail) {
      const snapshot = await this.runExecutionSnapshotRepository.getByRunId(runId);

      if (snapshot) {
        await this.runOrchestrator.dispatchRun(snapshot.input, { dispatchClass: 'interactive' });
      } else {
        const trigger = await this.messageRepository.getMessage(existing.triggerMessageId);
        if (!trigger || trigger.conversationId !== dto.conversationId) throw new Error('Automation Run trigger unavailable');
        return this.createRunFromInput(dto, undefined, { ...identity, runId, trigger });
      }
    }

    return { runId, conversationId: existing.conversationId, triggerMessageId: existing.triggerMessageId, status: existing.status };
  }

  async createRun(dto: CreateRunRequestDto, captureOwnerTurn?: true) {
    return this.createRunFromInput(dto.imageEditSelection
      ? { ...dto, imageEditSelection: Object.freeze({ ...dto.imageEditSelection }) } : dto, undefined, undefined, captureOwnerTurn);
  }

  private async savedVoiceInput(
    conversationId: string, first: Message | null, caption: CreateVoiceRunRequest['caption']
  ) {
    const following = await Promise.all((caption?.following ?? []).map(part => this.messageRepository.getMessage(part.messageId)));
    if (following.some((message, i) => first?.sequence === undefined || message?.sequence !== first.sequence + i + 1)) return undefined;

    const dialogue: { role: 'user' | 'assistant'; text: string }[] = [];

    for (const [index, message] of [first, ...following].entries()) {
      const assistantHash = caption?.following?.[index - 1]?.assistantTextHash;
      const role = assistantHash ? 'assistant' : 'user';
      if (message?.conversationId !== conversationId || message.role !== role || message.content.length !== 1
        || message.content[0].type !== 'text') return undefined;

      const text = message.content[0].text;
      if (assistantHash && (message.voice?.kind !== 'spoken' || message.voice.sessionId !== first?.voice?.sessionId
        || voiceProposalHash(text) !== assistantHash)) return undefined;
      dialogue.push({ role, text });
    }

    return {
      text: dialogue.filter(part => part.role === 'user').map(part => part.text).join('\n'),
      dialogue: dialogue.some(part => part.role === 'assistant') ? dialogue : undefined
    };
  }

  private async voiceDecisionInput(input: CreateVoiceRunRequest, speech: string, signal: AbortSignal, mode?: 'shadow'):
    Promise<{ first?: Message | null; shadowHistory?: Message[] } | undefined> {
    if (mode !== 'shadow') return { first: await this.messageRepository.getMessage(input.triggerMessageId) };

    // Check the saved first turn before projection or trimming could hide earlier work or media.
    const { sessionId, userId, conversationId, caption } = input;
    if (!this.voiceSessions || !caption || caption.following?.length || !speech.trim() || !input.tools?.length
      || input.acceptedInput !== undefined || input.reviewedUtterances || input.requestMediaIds
      || input.firstToolProposal || input.correctedToolAnswer || input.reconcilesRunIds) return;

    const [session, entries] = await Promise.all([
      this.voiceSessions.find(sessionId, userId),
      this.voiceSessions.entries(sessionId, userId)
    ]);
    signal.throwIfAborted();
    if (!session || !matchesShadowSession(session, input)) return;

    const users = entries.filter(entry => entry.speaker === 'user');
    const entry = users[0];
    if (users.length !== 1 || entry.epoch !== session.epoch || entry.sessionId !== sessionId
      || entry.id !== caption.entryId || entry.revision !== caption.revision
      || entry.messageId !== input.triggerMessageId || entry.text !== speech) return;

    const history = await this.messageRepository.getMessages(conversationId, { limit: entries.length + 1 });
    const byId = new Map(entries.map(part => [part.messageId, part]));
    if (!history.every(message => message.id && matchesSpokenEntry(session, byId.get(message.id), message))) return;
    return { first: history.find(message => message.id === entry.messageId), shadowHistory: history };
  }

  async decideFirstTool(input: CreateVoiceRunRequest, speech: string, evidenceId: string, signal: AbortSignal, mode?: 'shadow') {
    const shadow = mode === 'shadow';
    if (shadow && this.executionConfig?.get('voiceMedia.speculativeToolPlanningShadow') !== true) return undefined;
    if (this.executionConfig?.get('voiceMedia.singleDecisionTools') !== true || !this.toolCatalog?.schemas || !this.toolAvailability
      || !this.runRepository.saveWithVoiceProposal || !this.voiceGuard?.assertProposalCurrent)
      return undefined;

    signal.throwIfAborted();
    const [conversation, saved] = await Promise.all([
      this.conversationRepository.getConversationById(input.conversationId),
      this.voiceDecisionInput(input, speech, signal, mode)
    ]);
    if (conversation?.userId !== input.userId || !saved?.first) return undefined;

    const first = saved.first;
    const source = await this.savedVoiceInput(input.conversationId, first, input.caption);
    if (!source || source.text !== speech) return undefined;

    const model = input.model ?? conversation.model;
    if (!model) return undefined;

    const provider = await this.executionProviders?.getLlmProviderForModel(model);
    if (!provider?.supportsVoiceFirstTool?.(model)) return undefined;

    const trigger: Message = { ...first, content: [{ type: 'text', text: speech.trim() }] };
    const dto = { userId: input.userId, conversationId: input.conversationId, model, content: trigger.content,
      tools: input.tools, supportsSubagents: input.supportsSubagents === true };
    signal.throwIfAborted();
    const context = await this.prepareRunExecutionContext(dto, conversation, input.runId, {
      admission: input, trigger, preview: true, shadowHistory: saved.shadowHistory
    }, this.resolveExecutionSettings(dto, Date.now()));
    if (context.subagentCoordination || context.tools?.length === 0) return undefined;

    signal.throwIfAborted();
    const allowed = await this.toolAvailability.resolveForUser(input.userId, context.tools, input.conversationId, context.contextScope);
    const names = [...new Set(allowed.map(tool => tool.name))];
    const schemas = this.toolCatalog.schemas(names);
    const registered = new Set(schemas.map(schema => schema.name));
    const remaining = names.filter(name => !registered.has(name));
    const providerTools = this.toolCatalog.providerTools?.(remaining) ?? [];
    if (remaining.some(name => !providerTools.some(tool => tool.name === name))) return undefined;

    signal.throwIfAborted();
    const decision = await measureLatency(this.loggerService, shadow ? 'voice.first_tool.shadow' : 'voice.first_tool.decision',
      { runId: input.runId, sessionId: input.sessionId, catalogSize: schemas.length + providerTools.length },
      () => decideFirstVoiceTool(provider, context, schemas, input, speech, evidenceId, {
        signal,
        mode,
        providerTools,
        dialogue: source.dialogue,
        onFallback: shadow ? undefined : reason => this.loggerService.info('Voice selector deferred to ordinary review', { reason }),
        readAnswer: shadow ? undefined : item => this.toolCatalog?.readVoiceAnswer?.(item),
        receiptFunctions: this.toolCatalog?.voiceAnswerFunctions?.(names),
        answerCoverage: this.toolCatalog?.voiceReceiptCoverage?.(names),
        readResources: shadow ? undefined : () => this.toolCatalog?.voiceResources?.(names, { userId: input.userId, conversationId: input.conversationId, signal })
      }));

    return decision;
  }

  async createVoiceRun(input: CreateVoiceRunRequest) {
    return measureLatency(this.loggerService, 'voice.run.admission', {}, async () => {
      const [conversation, savedTrigger] = await Promise.all([
        this.conversationRepository.getConversationById(input.conversationId),
        this.messageRepository.getMessage(input.triggerMessageId)
      ]);
      const trigger = savedTrigger && input.acceptedInput !== undefined
        ? {
          ...savedTrigger,
          content: [
            ...savedTrigger.content.filter(item => item.type !== 'text'
              && (input.requestMediaIds === undefined || item.type !== 'image')),
            ...(input.requestMediaIds ?? []).map(mediaId => ({ type: 'image' as const, mediaId })),
            ...(input.acceptedInput ? [{ type: 'text' as const, text: input.reviewedUtterances?.length
              ? JSON.stringify({ assignedTask: input.acceptedInput, userUtterances: input.reviewedUtterances })
              : input.acceptedInput }] : [])
          ]
        } : savedTrigger;

      if (!conversation || conversation.userId !== input.userId || !trigger
        || trigger.conversationId !== input.conversationId || trigger.role !== 'user') {
        throw new AppError(404, 'Voice input not found.', { code: 'voice_input_not_found' });
      }

      const existing = await this.runRepository.getById(input.runId);

      if (existing) {
        if (existing.userId !== input.userId || existing.conversationId !== input.conversationId
          || existing.triggerMessageId !== input.triggerMessageId)
          throw new Error('Voice Run identity conflict');

        if (existing.status === 'queued' && !existing.engineExecutionId) {
          const snapshot = await this.runExecutionSnapshotRepository.getByRunId(existing.id);

          if (!snapshot) {
            if (input.correctedToolAnswer)
              observeLatency(this.loggerService, 'voice.corrected_result.admission', { runId: input.runId, reason: 'repair_requires_review' });
            return this.createRunFromInput({
              userId: input.userId,
              conversationId: input.conversationId,
              content: trigger.content,
              tools: input.tools,
              ...(input.model ? { model: input.model } : {})
            }, { admission: input, trigger, repair: true });
          }

          await this.runOrchestrator.dispatchRun(snapshot.input, { dispatchClass: 'interactive' });
        }

        return {
          runId: existing.id,
          conversationId: existing.conversationId,
          triggerMessageId: existing.triggerMessageId,
          status: existing.status
        };
      }

      if (input.firstToolProposal) {
        const source = await this.savedVoiceInput(input.conversationId, savedTrigger, input.firstToolProposal.caption);
        if (source === undefined || voiceProposalHash(source.text.trim()) !== input.firstToolProposal.sourceHash)
          throw new AppError(409, 'The reviewed voice input changed.', { code: 'voice_input_changed' });
      }

      return this.createRunFromInput({
        userId: input.userId,
        conversationId: input.conversationId,
        content: trigger.content,
        tools: input.tools,
        ...(input.model ? { model: input.model } : {})
      }, { admission: input, trigger });

    });
  }

  /** Authorize the selected placement without provisioning it. Machine workspaces require durable Runs. */
  private async requiresDurableComputerExecution(dto: CreateRunRequestDto): Promise<boolean> {
    if (!dto.computerId) return false;
    if (!this.computers) throw new AppError(422, 'Computer execution is unavailable.', { code: 'computer_unavailable' });
    try {
      const computer = this.computers.resolveForSelection
        ? await this.computers.resolveForSelection(dto.userId, dto.computerId)
        : await this.computers.resolveForAdmission(dto.userId, dto.computerId);
      return !!(computer.hosted || this.computers.requiresDurableExecution?.(computer));
    } catch {
      throw new AppError(422, 'Computer is unavailable for execution.', { code: 'computer_unavailable' });
    }
  }

  private async createRunFromInput(
    dto: CreateRunRequestDto,
    voice?: VoiceRunAdmission,
    automation?: AutomationRunIdentity & { runId: string; trigger?: Message },
    captureOwnerTurn?: true,
  ) {
    const admit = () => measureLatency(this.loggerService, 'run.admission', { conversationId: dto.conversationId }, async () => {
      const startedAt = Date.now();
      const timings: Record<string, number> = {};

      const timeStep = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
        const stepStartedAt = Date.now();

        try {
          return await measureLatency(this.loggerService, 'run.prepare.' + name, {}, operation);
        } finally {
          timings[name] = Date.now() - stepStartedAt;
        }
      };

      const conversation = await timeStep(
        "loadConversation",
        () => this.conversationRepository.getConversationById(dto.conversationId),
      );

      if (!conversation || conversation.userId !== dto.userId) {
        throw new AppError(404, "Conversation not found.", {
          code: "run_conversation_not_found",
        });
      }

      if (conversation.purpose === 'subagent') {
        throw new AppError(409, 'Create a Run through the Subagent resource.', { code: 'subagent_admission_required' });
      }

      const runId = automation?.runId ?? voice?.admission.runId ?? uuidv4();
      const placement = await this.resolveRunPlacement(dto, startedAt, Boolean(voice || automation));
      dto = placement.request;
      const execution = placement.execution;

      const providerStreamingEnabled =
        dto.providerStreamingEnabled ?? dto.stream ?? undefined;

      const {
        internalMessage,
        deferAudio,
        videoUnderstanding,
        model,
        settings,
        tools,
        instructions,
        trimmedMessageHistory,
        storedMemory,
        subagentCoordination,
        agentTeam,
        delegationTools,
        priorWorkUnexecuted,
        contextScope,
      } = await timeStep(
        "prepareRunExecutionContext",
        () => {
          const prepare = () => this.prepareRunExecutionContext(dto, conversation, runId, voice, execution, automation, captureOwnerTurn);

          return this.traces?.stage?.('prepare', prepare) ?? prepare();
        },
      );

      contextCounts({ admittedMessages: trimmedMessageHistory.length });
      recordTelemetry(() => this.metricsService.incrementModelRequest(model));
      const now = new Date();

      const run: Run = {
        id: runId,
        conversationId: dto.conversationId,
        triggerMessageId: internalMessage.id!,
        projectId: conversation.projectId ?? null,
        userId: dto.userId,
        origin: dto.origin ?? "interactive",
        ...(automation ? automationRunOrigin(automation) : {}),
        deviceEventWatcherId: dto.deviceEventWatcherId,
        deviceEventId: dto.deviceEventId,
        status: "queued",
        engineType: "native",
        createdAt: now,
        updatedAt: now,
      };

      // The mask belongs to the displayed user attachment, independent of the Run's execution snapshot.
      const displayMessage = attachSelectionToTrigger(internalMessage, dto.imageEditSelection);
      const savedTriggerMessage = automation?.trigger ?? await timeStep('saveRunWithTrigger', () => this.saveAdmissionTrigger(run, displayMessage, voice, captureOwnerTurn));

      await timeStep(
        "invalidateConversationContext",
        () => this.conversationContextService.invalidate(dto.userId, dto.conversationId),
      );

      const postMessageSideEffects: Promise<unknown>[] = [];

      if (savedTriggerMessage.role === 'user') {
        postMessageSideEffects.push(
          timeStep(
            "recordImplicitRead",
            () => this.conversationReadStateService.recordImplicitReadForConversationOwner(savedTriggerMessage, {
              publishEvent: false,
              ownerUserId: conversation.userId,
            }),
          ),
        );
      }

      postMessageSideEffects.push(
        timeStep(
          "recordConversationActivity",
          () => this.conversationActivityService.recordMessageActivity(savedTriggerMessage, undefined, {
            userId: conversation.userId,
            conversation,
            lastReadMessageSequence: savedTriggerMessage.sequence ?? null,
          }),
        ),
      );

      await Promise.all(postMessageSideEffects);

      await timeStep("initializeRunEventSequence", () => this.runEventSequenceGenerator.initialize(runId, 0));

      this.metricsService.incrementCounter("runs_created_total", 1, {
        engine_type: run.engineType,
        origin: run.origin ?? "interactive",
      });

      const firstToolProposal = matchVoiceProposal(voice, runId, savedTriggerMessage, {
        model, settings, instructions, tools, trimmedMessageHistory, contextScope,
      });
      const traceContext = this.traces?.capture();
      const startRunInput = {
        ...(traceContext && { traceContext }),
        ...(automation && 'phase' in automation && automation.phase === "evaluate" ? { watcherEvaluation: true as const } : {}),
        ...(firstToolProposal ? { firstToolProposal } : {}),
        ...(deferAudio && { deferAudio: true }),
        ...(dto.fastMode && { fastMode: true }),
        ...(dto.audioUnderstanding && { audioUnderstanding: dto.audioUnderstanding }),
        ...(videoUnderstanding && { videoUnderstanding }),
        ...(dto.imageEditSelection ? { imageEditSelection: dto.imageEditSelection } : {}),
        runId,
        userId: dto.userId,
        conversationId: dto.conversationId,
        conversationSnapshot: conversation,
        contextScope,
        triggerMessageId: savedTriggerMessage.id!,
        model,
        settings,
        tools,
        instructions: storedMemory?.instructions ?? instructions,
        ...(storedMemory && {memoryContextRange:storedMemory.range}),
        trimmedMessageHistory,
        subagentCoordination,
        agentTeam: agentTeam && automation && 'workflowRunId' in automation
          ? { ...agentTeam, workflowBound: true } : agentTeam,
        delegationTools,
        providerStreamingEnabled,
        ...(this.webRetrieval ? { webRetrievalPolicy: this.webRetrieval.snapshotPolicy() } : {}),
        ...(execution ? { execution } : {}),
        ...(dto.workspaceIds?.length ? { workspaceIds: dto.workspaceIds } : {}),
        ...(dto.computerId ? { computerId: dto.computerId } : {}),
        ...(voice ? {
          voice: {
            sessionId: voice.admission.sessionId,
            taskId: voice.admission.taskId,
            contextRevision: voice.admission.contextRevision,
            taskRevision: voice.admission.taskRevision,
            reconcilesRunIds: voice.admission.reconcilesRunIds,
            correctedToolAnswer: voice.repair ? undefined : bindCorrectedToolAnswer(voice.admission, priorWorkUnexecuted, this.toolCatalog, this.loggerService)
          }
        } : {})
      };

      this.loggerService.info("[RunAppService] Run created", {
        runId,
        userId: dto.userId,
        conversationId: dto.conversationId,
        triggerMessageId: savedTriggerMessage.id,
        model,
        dispatchClass: "interactive",
        providerStreamingEnabled: providerStreamingEnabled ?? null
      });

      try {
        // Persist attachment intent before dispatch; the engine applies it under its processing lease.
        await timeStep(
          "saveRunExecutionSnapshot",
          () => this.runExecutionSnapshotRepository.save(runId, startRunInput),
        );
      } catch (error: any) {
        await this.failRunDispatch(runId, error);

        throw error;
      }

      const createdEvent: RunEvent = {
        id: uuidv4(),
        runId,
        sequence: await this.runEventSequenceGenerator.next(runId),
        type: "run.created",
        payload: { runId },
        createdAt: now,
      };

      await timeStep(
        "appendAndPublishRunCreated",
        () => this.appendAndPublish(createdEvent, run),
      );

      const intakeDecision = await timeStep(
        "evaluateInteractiveDispatch",
        () => this.runIntakePolicy.evaluateInteractiveDispatch(),
      );

      if (intakeDecision.action === "defer") {
        run.statusDetail = intakeDecision.statusDetail;
        run.updatedAt = new Date();

        await timeStep("updateDeferredRun", () => this.runRepository.update(run));

        this.metricsService.incrementCounter("runs_deferred_total", 1, {
          reason: intakeDecision.reason,
          pressure_level: intakeDecision.pressureLevel,
          queue_name: intakeDecision.queueName ?? "unknown",
        });

        this.loggerService.warn("[RunAppService] Deferred run dispatch because queue pressure is elevated", {
          runId,
          conversationId: dto.conversationId,
          statusDetail: intakeDecision.statusDetail,
          reason: intakeDecision.reason,
          pressureLevel: intakeDecision.pressureLevel,
          queueName: intakeDecision.queueName ?? null,
          observedQueueDepth: intakeDecision.observedQueueDepth ?? null,
          observedActiveCount: intakeDecision.observedActiveCount ?? null,
          observedOldestQueuedAgeMs: intakeDecision.observedOldestQueuedAgeMs ?? null,
          timings,
          durationMs: Date.now() - startedAt,
        });

        return {
          runId,
          conversationId: dto.conversationId,
          triggerMessageId: savedTriggerMessage.id!,
          status: "queued",
        };
      }

      try {
        this.loggerService.debug("[RunAppService] Dispatching run to orchestrator", {
          runId,
          conversationId: dto.conversationId,
          providerStreamingEnabled: providerStreamingEnabled ?? null,
          dispatchClass: intakeDecision.dispatchClass,
        });

        const dispatchResult = await timeStep("dispatchRun", () => this.runOrchestrator.dispatchRun(startRunInput, {
          dispatchClass: intakeDecision.dispatchClass,
          queuedAt: now,
        }));

        if (dispatchResult.executionId) {
          run.engineExecutionId = dispatchResult.executionId;
          run.updatedAt = new Date();

          await timeStep("updateRunExecutionId", () => this.runRepository.update(run));
        }
      } catch (error: any) {
        await this.failRunDispatch(runId, error);

        throw error;
      }

      this.loggerService.info('[RunAppService] createRun timing', {
        runId,
        userId: dto.userId,
        conversationId: dto.conversationId,
        triggerMessageId: savedTriggerMessage.id,
        model,
        providerStreamingEnabled: providerStreamingEnabled ?? null,
        trimmedMessageCount: trimmedMessageHistory.length,
        timings,
        durationMs: Date.now() - startedAt,
      });

      return {
        runId,
        conversationId: dto.conversationId,
        triggerMessageId: savedTriggerMessage.id!,
        status: "queued",
      };

    });

    const execute = () => this.traces?.stage?.('admission', admit) ?? admit();
    const sink = this.diagnostics;
    if (!sink?.enabled) return execute();

    return withinRun(execute, (batch, created) => {
      if (created?.runId) sink.submit(created.runId, batch);
    }, { phase: 'admission', observer: sink });
  }

  private async resolveRunPlacement(request: CreateRunRequestDto, startedAt: number, explicitPlacementOnly: boolean) {
    if (!explicitPlacementOnly && !request.computerId && !request.workspaceIds?.length && this.computers?.preferredComputerId) {
      const preferred = await this.computers.preferredComputerId(request.userId, request.conversationId);
      if (preferred) request = { ...request, computerId: preferred };
    }
    const requiresDurability = request.computerId ? await this.requiresDurableComputerExecution(request)
      : !explicitPlacementOnly && this.computers?.requiresDurableDefaultExecution?.() === true;
    if (requiresDurability && request.execution?.durable === false) {
      throw new AppError(422, 'This Computer requires durable execution.', { code: 'computer_requires_durable_execution' });
    }
    const execution = this.resolveExecutionSettings(request, startedAt);
    if (request.workspaceIds?.length && (!execution?.durable || !this.workspaceRuns?.attachRunWorkspaces)) {
      throw new AppError(422, 'Workspace attachment requires enabled durable execution.', { code: 'workspace_attachment_unavailable' });
    }

    return { request, execution };
  }

  private async saveAdmissionTrigger(run: Run, message: Message, voice?: VoiceRunAdmission, captureOwnerTurn?: true) {
    if (captureOwnerTurn && !voice && run.origin === "interactive") return this.runRepository.saveWithTrigger(run, message, true);
    if (!voice) return this.runRepository.saveWithTrigger(run, message);
    if (voice.repair) return voice.trigger;
    const proposal = voice.admission.firstToolProposal;
    if (proposal) {
      if (!this.runRepository.saveWithVoiceProposal) {
        throw new AppError(409, 'Run storage cannot validate the spoken input.', { code: 'voice_input_changed' });
      }
      await this.runRepository.saveWithVoiceProposal(run, voice.admission.sessionId, proposal);
    } else {
      await this.runRepository.save(run);
    }

    return voice.trigger;
  }

  async prepareSubagentRun(lease: SubagentDispatchLease) {
    const { subagent, admission } = lease;
    const run = await this.runRepository.getById(admission.runId);

    if (run?.userId !== subagent.userId || run.subagentId !== subagent.id
      || run.conversationId !== subagent.conversationId) {
      throw new AppError(404, 'Subagent Run not found.', { code: 'run_not_found' });
    }

    const existing = await this.runExecutionSnapshotRepository.getByRunId(run.id);

    if (existing) {
      return existing.input;
    }

    const conversation = await this.conversationRepository.getConversationById(run.conversationId);

    if (conversation?.userId !== run.userId) {
      throw new AppError(404, 'Subagent Run not found.', { code: 'run_not_found' });
    }

    const configuration = admission.configuration ?? subagent.configuration;
    const { model, settings, instructions } = configuration;
    const contextScope = await this.scopes!.resolve(run.userId, run.conversationId, configuration.contextScope);
    const execution = await this.resolveSubagentExecutionSettings(lease, run, model);
    const info = (await this.modelService.getModels()).find(candidate => candidate.id === model);
    const tools = info?.supportsTools === true
      ? [...configuration.tools, { name: 'subagent_progress' },
          ...(configuration.teamWorkspace ? TEAM_WORKSPACE_TOOLS.map(name => ({ name })) : []),
          ...(configuration.teamMessaging ? TEAM_PEER_TOOLS.map(name => ({ name })) : [])]
      : configuration.tools;

    await this.resolveAvailableRunModel(model);
    await this.modelService.validateSettings?.(model, settings);

    const existingTrigger = await this.messageRepository.getMessage(run.triggerMessageId);
    assertRecordingSupport(existingTrigger ?? admission, info?.inputModalities);
    assertAttachmentLimits(existingTrigger ?? admission, info?.inputLimits);

    const trigger: Message = existingTrigger ?? {
      id: run.triggerMessageId,
      role: 'user',
      content: await this.contentMediaService.storeContentMedia(admission.content, {
        userId: run.userId,
        conversationId: run.conversationId,
        runId: run.id,
        messageId: run.triggerMessageId,
        maxVideoUploadBytes: info?.inputLimits?.maxVideoUploadBytes,
        scope: 'trigger',
      }),
      conversationId: run.conversationId,
      timestamp: admission.createdAt,
    };
    const budget = {
      tools, settings, preserveProjection: execution?.defaultContextBudget,
      contextWindowTokens: admissionContextWindow(execution),
    };
    const readText = this.budgetedHistoryReader();
    const textHistory = readText
      ? await this.messageContextService.trimPlainTextHistory?.(
        run.userId, trigger, instructions, model, budget,
        accept => readText(run.conversationId, accept), true,
      ) : undefined;
    const history = textHistory ? [] : await this.messageRepository.getMessages(run.conversationId);
    const projected = execution?.durable
      ? await this.projectHistoricalMessages(run.conversationId, history.filter(message => message.id !== trigger.id), tools)
      : history.filter(message => message.id !== trigger.id);

    const videoUnderstanding = resolveVideoUnderstanding(trigger, projected, info?.videoUnderstanding);
    const executionHistory = [...projectMediaHistory(projected, info?.inputModalities, info?.inputLimits, trigger), trigger];
    const trimmedMessageHistory = textHistory ?? await this.messageContextService.trimToContextLimit(
      run.userId,
      executionHistory,
      instructions,
      model,
      budget,
    );

    if (!await this.messageRepository.getMessage(run.triggerMessageId)) {
      await this.messageRepository.save(trigger);
      await this.conversationContextService.invalidate(run.userId, run.conversationId);
    }

    const input = {
      runId: run.id,
      userId: run.userId,
      conversationId: run.conversationId,
      conversationSnapshot: conversation,
      contextScope,
      ...(info?.inputLimits?.audioSegmentSeconds && { deferAudio: true }),
      ...(videoUnderstanding && { videoUnderstanding }),
      subagentBudget: true as const,
      ...(configuration.teamLeadRequestReserve && { teamLeadRequestReserve: configuration.teamLeadRequestReserve }),
      ...(configuration.teamClaimCount && { teamClaimCount: configuration.teamClaimCount }),
      ...(configuration.teamRequestLimit && { teamRequestLimit: configuration.teamRequestLimit }),
      traceContext: configuration.traceContext,
      triggerMessageId: run.triggerMessageId,
      model,
      settings,
      tools,
      instructions,
      trimmedMessageHistory,
      ...(execution ? { execution } : {}),
    };

    await this.runExecutionSnapshotRepository.save(run.id, input);
    await this.runEventSequenceGenerator.initialize(run.id, 0);

    return input;
  }

  private async resolveSubagentExecutionSettings(lease: SubagentDispatchLease, run: Run, model: string): Promise<ResolvedRunExecutionSettings | undefined> {
    const parentId = lease.admission.parentRunId ?? run.parentRunId ?? lease.subagent.parentRunId;
    const [parent, snapshot] = await Promise.all([
      this.runRepository.getById(parentId), this.runExecutionSnapshotRepository.getByRunId(parentId),
    ]);

    if (!parent || parent.userId !== run.userId || (run.parentRunId && run.parentRunId !== parentId)
      || (lease.subagent.parentConversationId && parent.conversationId !== lease.subagent.parentConversationId)
      || snapshot?.input.runId !== parentId || snapshot.input.userId !== run.userId
      || snapshot.input.conversationId !== parent.conversationId) {
      throw new AppError(404, 'Subagent Run not found.', { code: 'run_not_found' });
    }

    const inherited = snapshot.input.execution;

    this.assertSupportedExecutionVersion(inherited);
    const now = Date.now();
    const deadline = inherited?.durable && inherited.deadlineAt !== undefined
      ? Date.parse(inherited.deadlineAt) : undefined;

    if (deadline !== undefined && (!Number.isFinite(deadline) || deadline <= now)) {
      throw new AppError(409, 'The original execution deadline has elapsed.', { code: 'run_execution_deadline_exceeded' });
    }

    const execution = this.resolveExecutionSettings({
      userId: run.userId,
      conversationId: run.conversationId,
      content: [],
      model,
      ...(inherited?.durable ? {
        execution: {
          maxToolCallRounds: inherited.maxToolCallRounds,
          maxDurationMs: deadline === undefined ? inherited.maxDurationMs ?? null : deadline - now,
          context: inherited.context,
          budget: inherited.budget,
        }
      } : {}),
    }, now);
    await this.validateRunModelRoute(model);

    return execution;
  }

  async getRun(runId: string, userId: string) {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId)
      return null;

    return this.withSafeStoredFailure(run);
  }

  async getRunSteeringSequence(runId: string, userId: string, conversationId: string): Promise<number | null> {
    const run = await this.runRepository.getById(runId);
    if (run?.id !== runId || run.userId !== userId || run.conversationId !== conversationId ||
        run.status !== 'completed' || run.cancelRequestedAt) return null;

    // A prepared request alone does not confirm delivery on a failed or stopped
    // attempt. Only the Code owner can reconcile a lost receipt after completion.
    const snapshot = await this.runExecutionSnapshotRepository.getByRunId(runId);
    const input = snapshot?.input;
    if (snapshot?.runId !== runId || !input?.execution?.durable || input.userId !== userId ||
        input.runId !== runId || input.conversationId !== conversationId ||
        !input.tools?.some(tool => tool.name === 'gaiaCodeRepository')) return null;

    const continuation = await this.continuations?.get(runId);
    if (continuation?.runId !== runId || !continuation.workingContext?.length) return null;

    return continuation.steeringSequence ?? 0;
  }

  async getRunExecutionStatus(runId: string, userId: string): Promise<RunExecutionStatusDto | null> {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId) return null;

    const [snapshot, continuation, checkpoint] = await Promise.all([
      this.runExecutionSnapshotRepository.getByRunId(runId),
      this.continuations?.get(runId),
      this.runApprovalService?.getActiveCheckpointForRun(runId),
    ]);

    return {
      runId,
      settings: snapshot?.input.execution,
      consumedToolRounds: Math.max(continuation?.rounds ?? 0, checkpoint?.consumedRounds ?? 0),
      compactions: continuation?.compactions ?? 0,
      contextCountingSkips: continuation?.contextCountingSkips ?? 0,
      recoveryRequired: run.statusDetail === 'waiting_for_recovery',
      budgetRequired: run.statusDetail === 'waiting_for_budget',
      policyRevision: await this.executionPolicies?.getRevision(runId, userId) ?? 0,
      sharedBudget: await this.sharedBudgets?.getExecutionBudget(userId, runId),
      uncertainToolCallIds: checkpoint?.toolCalls.filter(call => call.executionStatus === 'executing')
        .map(call => call.providerCallId) ?? [],
    };
  }

  async resumeInterruptedRun(runId: string, userId: string): Promise<void> {
    const run = await this.runRepository.getById(runId);

    if (run?.userId !== userId) throw new AppError(404, 'Run not found.', { code: 'run_not_found' });

    if (run.status !== 'running' || !['waiting_for_recovery', 'waiting_for_budget'].includes(run.statusDetail ?? '') || run.cancelRequestedAt) {
      throw new AppError(409, 'This Run is not waiting for recovery.', { code: 'run_recovery_not_pending' });
    }

    const [snapshot, continuation, checkpoint] = await Promise.all([
      this.runExecutionSnapshotRepository.getByRunId(runId),
      this.continuations?.get(runId),
      this.runApprovalService?.getActiveCheckpointForRun(runId),
    ]);

    if (!snapshot?.input.execution?.durable || (!continuation && (run.statusDetail !== 'waiting_for_budget' || checkpoint)) || !this.runRepository.resumeInterruptedRun) {
      throw new AppError(409, 'A durable continuation is required to resume.', { code: 'run_continuation_unavailable' });
    }

    this.assertSupportedExecutionVersion(snapshot.input.execution);

    if (!continuation) {
      const events = await this.runEventRepository.list(runId);
      const invocations = await this.recordedInvocations?.getByRunId(runId);
      // A missing continuation is safe only before any model/tool output. Require
      // the original event chain and tool journal; absence of a repository is not evidence.
      if (!invocations || invocations.length || !events.some(event => event.type === 'run.created')
        || events.some(event => !['run.created', 'run.waiting_for_budget'].includes(event.type)))
        throw new AppError(409, 'Saved execution progress requires a continuation before resuming.', { code: 'run_continuation_unavailable' });
    }

    if (!(await this.canReconcileCheckpoint(runId, userId, checkpoint))) {
      throw new AppError(409, 'Resolve uncertain actions and pending approvals before resuming.', { code: 'run_recovery_unresolved' });
    }

    const deadline = snapshot.input.execution.deadlineAt;

    if (deadline !== undefined && (!Number.isFinite(Date.parse(deadline)) || Date.parse(deadline) <= Date.now())) {
      throw new AppError(409, 'The original execution deadline has elapsed.', { code: 'run_execution_deadline_exceeded' });
    }

    const roundLimit = snapshot.input.execution.maxToolCallRounds;

    if (roundLimit != null && Math.max(continuation?.rounds ?? 0, checkpoint?.consumedRounds ?? 0) >= roundLimit)
      throw new AppError(409, 'Extend the tool round budget before resuming.', { code: 'tool_round_limit_exceeded' });

    if (run.statusDetail === 'waiting_for_budget' && this.sharedBudgets
      && (snapshot.input.execution?.version === 1 || snapshot.input.subagentCoordination || snapshot.input.subagentBudget)) {
      try {
        await this.sharedBudgets.assertExecutionBudgetActive(userId, runId, new Date());
        const budget = await this.sharedBudgets.getExecutionBudget(userId, runId);

        if (!budget || budget.legacyUsagePolicyUnknown) throw new SubagentStateError('budget_capacity_unknown');

        const limits = budget.limits;
        // Pending assignment calls were deferred before admission. Existing accepted
        // invocations can replay at the cap, and model-only completion needs none.
        if (limits.maxAdmissions != null) {
          let requiredAdmissions = 0;

          for (const call of checkpoint?.toolCalls ?? []) {
            if (call.executionStatus !== 'pending'
              || !['subagent_spawn', 'subagent_message', 'team_assign'].includes(call.toolName)) continue;

            const admitted = await this.sharedBudgets.getAdmissionByParentInvocation(userId, runId, `${runId}:${call.providerCallId}`);

            if (!admitted) requiredAdmissions++;
          }

          if (budget.admissionCount + requiredAdmissions > limits.maxAdmissions)
            throw new SubagentStateError('budget_exhausted');
        }

        if ((limits.maxRequests != null && budget.modelRequestCount >= limits.maxRequests)
          || (limits.maxReservedInputTokens != null && budget.reservedInputTokens >= limits.maxReservedInputTokens)
          || (limits.maxReservedOutputTokens != null && budget.reservedOutputTokens >= limits.maxReservedOutputTokens)
          || (limits.maxReservedCostMicroUnits != null && budget.reservedCostMicroUnits > limits.maxReservedCostMicroUnits))
          throw new SubagentStateError('budget_exhausted');
        // Exactly consumed monetary policy can still admit a qualified zero-cost
        // request. The atomic reservation checks the actual next-call ceiling.
      }
      catch (error) {
        if (error instanceof SubagentStateError) throw new AppError(409, 'Extend or qualify the shared budget before resuming.', { code: `subagent_${error.code}` });

        throw error;
      }
    }

    const resumed = await this.runRepository.resumeInterruptedRun(runId, userId, run.updatedAt);

    if (!resumed) throw new AppError(409, 'Run state changed; refresh before resuming.', { code: 'run_recovery_conflict' });

    // Once queued, policy extension is no longer permitted. Reload after the CAS
    // so an extension committed during validation cannot be overwritten by an
    // older input, even when database timestamps share the same millisecond.
    const admittedSnapshot = await this.runExecutionSnapshotRepository.getByRunId(runId);

    if (!admittedSnapshot || admittedSnapshot.input.userId !== userId || admittedSnapshot.input.runId !== runId)
      throw new AppError(409, 'The saved Run input is unavailable.', { code: 'run_continuation_unavailable' });
    // Keep the queued snapshot intact if dispatch fails; normal recovery may retry dispatch.
    await this.runOrchestrator.dispatchRun(admittedSnapshot.input, { dispatchClass: 'interactive' });
  }

  async extendExecutionPolicy(runId: string, userId: string, extension: RunExecutionPolicyExtension) {
    if (!this.executionPolicies) throw new AppError(503, 'Execution policy changes are unavailable.');

    const run = await this.runRepository.getById(runId);

    if (run?.userId !== userId) throw new AppError(404, 'Run not found.', { code: 'run_not_found' });

    const policy = this.executionConfig?.getOptional<RunExecutionPolicy>('ai.llm.options.execution');
    const rounds = extension.limits.maxToolCallRounds;

    if (rounds !== undefined && policy?.maximumToolCallRounds != null && (rounds === null || rounds > policy.maximumToolCallRounds))
      throw new AppError(422, 'The extension exceeds the operator tool round ceiling.', { code: 'run_execution_policy_rejected' });

    const legacyCeiling = this.executionConfig?.getOptionalNumber('queues.registry.runs.execution.maxDurationMs');
    const ceiling = legacyCeiling && legacyCeiling > 0 ? Math.min(policy?.maximumDurationMs ?? legacyCeiling, legacyCeiling) : policy?.maximumDurationMs;
    const deadline = extension.limits.deadlineAt;

    if (deadline !== undefined && ceiling != null && (deadline === null || !Number.isFinite(Date.parse(deadline)) || Date.parse(deadline) > run.createdAt.getTime() + ceiling))
      throw new AppError(422, 'The extension exceeds the operator duration ceiling.', { code: 'run_execution_policy_rejected' });

    try {
      return await this.executionPolicies.extend(runId, userId, extension);
    }
    catch (error) {
      if (error instanceof RunExecutionPolicyConflict)
        throw new AppError(error.code === 'not_found' ? 404 : 409, 'Execution policy could not be extended. Refresh the Run and check the requested limits.', { code: `run_policy_${error.code}` });

      throw error;
    }
  }

  async extendSharedBudget(runId: string, userId: string, extension: Omit<ExtendSubagentBudgetInput, 'now'>) {
    if (!this.sharedBudgets) throw new AppError(503, 'Shared budget changes are unavailable.');

    try {
      return await this.sharedBudgets.extendExecutionBudget(userId, runId, { ...extension, now: new Date() });
    }
    catch (error) {
      if (error instanceof SubagentStateError)
        throw new AppError(error.code === 'not_found' ? 404 : 409, 'Shared budget could not be extended. Refresh the budget and check the requested limits.', { code: `subagent_${error.code}` });

      throw error;
    }
  }

  async getRunToolResult(runId: string, userId: string, checkpointId: string, providerCallId: string): Promise<RunToolCallExecutionResult | null> {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId) return null;

    const delivery = await this.runApprovalService?.getOwnedToolResultForDelivery?.(runId, userId, checkpointId, providerCallId);
    return delivery?.result ?? null;
  }

  private async canReconcileCheckpoint(runId: string, userId: string, checkpoint?: RunApprovalCheckpoint | null): Promise<boolean> {
    if (checkpoint?.toolCalls.some(call => call.approvalStatus === 'pending')) return false;

    for (const call of checkpoint?.toolCalls ?? []) {
      if (call.executionStatus !== 'executing') continue;

      if (!call.toolName?.startsWith('workspace_') || !this.workspaceRuns?.reconcileToolInvocation) return false;

      const outcome = await this.workspaceRuns.reconcileToolInvocation({
        userId, parentRunId: runId, providerToolCallId: call.providerCallId,
        toolName: call.toolName, argumentsJson: JSON.stringify(call.toolArguments),
      });

      if (outcome.status !== 'completed') return false;
    }

    return true;
  }

  async releaseTransientInputMedia(runId: string, userId: string, mediaIds: string[]): Promise<string[]> {
    const run = await this.runRepository.getById(runId);

    if (run?.userId !== userId) {
      throw new AppError(404, "Run not found.", { code: "run_not_found" });
    }

    if (!["completed", "failed", "cancelled"].includes(run.status)) {
      throw new AppError(409, "Run input media cannot be released while execution is active.", {
        code: "run_input_media_active",
      });
    }

    if (!mediaIds.length) return [];

    // Claim working copies while the original is still pinned. If cleanup
    // stops here, storage maintenance can finish the claim even after a retry.
    const copies = await this.continuations?.releaseTransientMedia(runId, userId, mediaIds) ?? [];
    await this.runExecutionSnapshotRepository.deleteByRunId(runId);
    await this.redactTransientInput(run.triggerMessageId, new Set(mediaIds));

    return copies;
  }

  private async redactTransientInput(messageId: string, transientIds: ReadonlySet<string>): Promise<void> {
    const trigger = await this.messageRepository.getMessage(messageId);

    if (!trigger)
      return;

    const retained = trigger.content.filter(item => !("mediaId" in item && transientIds.has(item.mediaId)));

    if (retained.length === trigger.content.length)
      return;

    const marker = { type: "text" as const, text: "[Ephemeral realtime analysis frame removed after processing.]" };

    await this.messageRepository.updateContent(trigger.id!, [...retained, marker]);
  }

  /** Read approval state without rebuilding the Run's recovery projection. */
  async getPendingRunApproval(runId: string, userId: string): Promise<PendingRunApproval | null> {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId)
      return null;

    const approval = await this.runApprovalService?.getPendingApprovalForRun(runId) ?? null;

    return approval ? await this.contentMediaService.resolveStructuredMedia(projectPendingRunApprovalForDelivery(approval), "delivery", userId) as PendingRunApproval : null;
  }

  async getRunRecovery(runId: string, userId: string) {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId)
      return null;

    const storedSnapshot = await overlayLiveRunRecovery(
      run,
      await this.runRecoverySnapshotService.getSnapshot(run),
      this.runEventRepository,
      this.runLiveEventBuffer
    );
    const snapshot = this.invocationLifecycle ? await this.invocationLifecycle.recover(storedSnapshot) : storedSnapshot;
    const pendingApproval = await this.runApprovalService?.getPendingApprovalForRun(runId) ?? null;
    const recovery = this.withSafeRecoveryFailure(snapshot);
    if (recovery.partialMessage) delete recovery.partialMessage.conversationSources;
    await this.hydrateSavedRecoveryMessage(run, recovery);
    const projectedSnapshot = projectRunRecoveryForDelivery(recovery);
    const voice = (await this.runExecutionSnapshotRepository.getByRunId(runId))?.input.voice;

    if (voice && projectedSnapshot.partialMessage)
      projectedSnapshot.partialMessage = {
        ...projectedSnapshot.partialMessage,
        voice: {
          kind: 'task_result',
          sessionId: voice.sessionId,
          taskId: voice.taskId,
          contextRevision: voice.contextRevision
        },
      };

    if (run.status === 'running'
      && ['waiting_for_voice_context', 'waiting_for_approval'].includes(run.statusDetail ?? '')) {
      const task = voice !== undefined ? await this.voiceSessions?.taskControl(voice.sessionId, userId, voice.taskId) : undefined;

      if (task?.hold && task.runId === runId)
        projectedSnapshot.voiceContext = {
          sessionId: task.sessionId,
          taskId: task.taskId,
          taskRevision: task.taskRevision,
          holdId: task.hold.id,
          answerFailure: failedClarificationAnswer(
            await this.voiceSessions!.delegations(task.sessionId, userId), task.taskId, task.hold.id),
          question: task.hold.question
        };
    }

    return await this.contentMediaService.resolveStructuredMedia(
      pendingApproval ? { ...projectedSnapshot, pendingApproval: projectPendingRunApprovalForDelivery(pendingApproval) } : projectedSnapshot,
      "delivery", userId,
    ) as typeof projectedSnapshot;
  }

  // The durable event only identifies the answer. Resolve titles against
  // current permissions on every delivery, including replay and reconnect.
  private async answerSources(run: Run) {
    if (!run.resultMessageId || run.status !== 'completed' || !this.recall?.getRunSources
      || !this.executionConfig?.getOptionalBoolean('conversationRecall.enabled')
      || this.executionConfig.getOptionalBoolean('conversationNavigation.continuation') === false) return {};
    const conversationSources = await this.recall.getRunSources(
      { userId: run.userId, conversationId: run.conversationId, runId: run.id },
      this.executionConfig.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true,
    ).catch(() => undefined);
    return conversationSources?.length ? { conversationSources } : {};
  }

  private async hydrateSavedRecoveryMessage(run: Run, snapshot: RunRecoverySnapshot): Promise<void> {
    if (!run.resultMessageId) return;

    const message = await this.messageRepository.getMessage(run.resultMessageId);

    if (message?.conversationId !== run.conversationId) return;

    snapshot.partialMessage = {
      messageId: message.id,
      contentItems: message.content,
      ...await this.answerSources(run),
      ...(message.webSources ? { webSources: message.webSources } : {}),
      ...(message.voice ? { voice: message.voice } : {}),
    };
  }

  async getRunEvents(runId: string, userId: string, after?: number) {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId)
      return [];

    const durableEvents = await this.runEventRepository.list(runId, after);
    const durableSequences = new Set(durableEvents.map((event) => event.sequence));
    const liveEvents = (await this.runLiveEventBuffer.list(runId, after))
      .filter((event) => !durableSequences.has(event.sequence));

    if (liveEvents.length === 0) {
      return durableEvents.map((event) => this.withSafeFailureEvent(event));
    }

    const events = [...durableEvents, ...liveEvents]
      .sort((left, right) => left.sequence - right.sequence)
      .map((event) => this.withSafeFailureEvent(event));

    return events;
  }

  async listRuns(conversationId: string, userId: string, limit = 50, hasSubagents?: boolean, activeOnly = false): Promise<Run[]> {
    const conversation = await this.conversationRepository.getConversationById(conversationId);

    if (conversation?.userId !== userId)
      return [];

    const runs = await this.runRepository.listByConversation(conversationId, limit, hasSubagents, activeOnly);

    return runs.filter(run => run.userId === userId).map(run => this.withSafeStoredFailure(run));
  }

  async resolveRunEventForDelivery(event: RunEvent): Promise<RunEvent> {
    const run = await this.runRepository.getById(event.runId);
    const projected = projectRunEventForDelivery(event);
    const payload = projected.payload;
    if (event.type === 'run.completed' && run?.resultMessageId && payload && typeof payload === 'object'
      && 'resultMessageId' in payload && payload.resultMessageId === run.resultMessageId) {
      const sources = await this.answerSources(run);
      if (sources.conversationSources) {
        const message = await this.messageRepository.getMessage(run.resultMessageId);
        if (message?.conversationId === run.conversationId) {
          projected.payload = { ...payload, message: {
            ...message, ...sources, content: projectMessageContentForDelivery(message.content),
          } };
        }
      }
    }
    return {
      ...projected,
      payload: await this.contentMediaService.resolveStructuredMedia(projected.payload, "delivery", run?.userId),
    };
  }

  async approveRunApproval(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<void> {
    await this.decideRunApproval(runId, approvalRequestId, userId, "approved", audit);
  }

  async resumeVoiceTask(runId: string, userId: string): Promise<void> {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId || run.status !== 'running'
      || (run.statusDetail !== 'waiting_for_voice_context' && run.statusDetail !== 'waiting_for_approval'))
      return;

    const snapshot = await this.runExecutionSnapshotRepository.getByRunId(runId);

    if (!snapshot?.input.voice || snapshot.input.userId !== userId)
      return;

    try {
      await this.voiceGuard?.assertCurrent(runId, userId);
    }
    catch (error) {
      if (error instanceof VoiceContextSuspended) {
        return;
      }

      throw error;
    }

    const checkpoint = await this.runApprovalService?.getActiveCheckpointForRun(runId);
    const decided = checkpoint?.status === 'approved' || checkpoint?.status === 'rejected';
    if (run.statusDetail === 'waiting_for_approval' && !(decided && checkpoint.approvalRequestId)) return;
    if (!checkpoint)
      throw new Error('Voice continuation is unavailable');

    await this.runOrchestrator.dispatchRun(snapshot.input, {
      dispatchClass: 'interactive',
      ...(decided && checkpoint.approvalRequestId && { approvalRequestId: checkpoint.approvalRequestId }),
    });
  }

  async notifyVoiceTaskInput(runId: string, userId: string): Promise<void> {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId || !['queued', 'running'].includes(run.status))
      return;

    const persisted = await this.runEventRepository.list(runId);

    await this.runEventSequenceGenerator.initialize(runId, persisted.reduce((latest, event) => Math.max(latest, event.sequence), 0));
    await this.appendAndPublish({
      id: uuidv4(),
      runId,
      sequence: await this.runEventSequenceGenerator.next(runId),
      type: 'voice.context.input',
      payload: {},
      createdAt: new Date()
    }, run);
  }

  async rejectRunApproval(
    runId: string,
    approvalRequestId: string,
    userId: string,
    audit?: RunApprovalDecisionAuditInput
  ): Promise<void> {
    await this.decideRunApproval(runId, approvalRequestId, userId, "rejected", audit);
  }

  async getRunResult(runId: string, userId: string) {
    const run = await this.runRepository.getById(runId);

    if (!run || run.userId !== userId)
      return null;

    const safeRun = this.withSafeStoredFailure(run);

    if (!run.resultMessageId) {
      if (run.status === "failed" || run.status === "cancelled") {
        return {
          runId,
          status: run.status,
          errorMessage: safeRun.errorMessage,
          errorCode: safeRun.errorCode,
          errorRetryable: safeRun.errorRetryable,
        };
      }

      return null;
    }

    // Fetch the assistant message as the result
    const message = await this.messageRepository.getMessage(run.resultMessageId);

    if (!message)
      return null;

    return {
      runId,
      status: run.status,
      message: {
        ...message,
        ...await this.answerSources(run),
        content: await this.contentMediaService.resolveContentMedia(projectMessageContentForDelivery(message.content), "delivery", userId),
      },
      errorMessage: safeRun.errorMessage,
      errorCode: safeRun.errorCode,
      errorRetryable: safeRun.errorRetryable,
    };
  }

  private withSafeStoredFailure(run: Run): Run {
    if (run.status === 'running' && run.statusDetail === 'waiting_for_recovery') {
      const failure = storedRunRecoveryExplanation(run.errorCode);
      return { ...run, errorCode: failure.code, errorMessage: failure.message, errorRetryable: false };
    }

    if (run.status !== "failed" && run.status !== "cancelled")
      return run;

    const failure = classifyStoredAIExecutionFailure(run.errorCode, run.status);

    return {
      ...run,
      errorMessage: failure.message,
      errorCode: failure.code,
      errorRetryable: failure.retryable,
    };
  }

  private withSafeRecoveryFailure<T extends {
    status: string;
    statusDetail?: string | null;
    errorMessage?: string | null;
    errorCode?: string | null;
    errorRetryable?: boolean | null;
  }>(snapshot: T): T {
    if (snapshot.status === 'running' && snapshot.statusDetail === 'waiting_for_recovery') {
      const failure = storedRunRecoveryExplanation(snapshot.errorCode);
      return { ...snapshot, errorCode: failure.code, errorMessage: failure.message, errorRetryable: false };
    }

    if (snapshot.status !== "failed" && snapshot.status !== "cancelled")
      return snapshot;

    const failure = classifyStoredAIExecutionFailure(snapshot.errorCode, snapshot.status);

    return {
      ...snapshot,
      errorMessage: failure.message,
      errorCode: failure.code,
      errorRetryable: failure.retryable,
    };
  }

  private withSafeFailureEvent(event: RunEvent): RunEvent {
    if (event.type === 'run.recovery_required') {
      const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
      const failure = storedRunRecoveryExplanation(typeof payload.code === 'string' ? payload.code : undefined);

      return { ...event, payload: { runId: event.runId, code: failure.code, error: failure.message, retryable: false } };
    }

    if (event.type !== "run.failed" && event.type !== "error")
      return event;

    const payload = event.payload && typeof event.payload === "object"
      ? event.payload as Record<string, unknown>
      : {};
    const failure = classifyStoredAIExecutionFailure(
      typeof payload.code === "string" ? payload.code : undefined,
    );
    const resultMessageId = typeof payload.resultMessageId === "string"
      && /^[a-zA-Z0-9_-]{1,128}$/.test(payload.resultMessageId) ? payload.resultMessageId : undefined;

    return {
      ...event,
      type: "run.failed",
      payload: {
        runId: event.runId,
        error: failure.message,
        code: failure.code,
        retryable: failure.retryable,
        ...(resultMessageId ? { resultMessageId } : {}),
      },
    };
  }

  async cancelRun(runId: string, userId: string) {
    const run = await this.runRepository.getById(runId);

    if (!run)
      throw new Error("Run not found");

    if (run.userId !== userId)
      throw new Error("Not authorized to cancel this run");

    const voice = (await this.runExecutionSnapshotRepository.getByRunId(runId))?.input.voice;

    if (voice !== undefined) {
      if (!this.voiceSessions)
        throw new Error('Voice task authority is unavailable');

      await this.voiceSessions.cancelTaskRun(voice.sessionId, userId, voice.taskId, runId);
    }

    const pendingApprovalRequestId = run.status === "running" && run.statusDetail === "waiting_for_approval"
      ? await this.findPendingApprovalRequestId(runId)
      : null;

    const result = await this.runEngine.cancelRun(runId);

    if (pendingApprovalRequestId) {
      await this.toolApprovalNotificationService.resolveApprovalNotification({
        userId,
        approvalRequestId: pendingApprovalRequestId,
        decision: "cancelled",
      });
    }

    return result;
  }

  private async findPendingApprovalRequestId(runId: string): Promise<string | null> {
    const events = await this.runEventRepository.list(runId);

    for (const event of [...events].reverse()) {
      if (event.type !== "approval.required") {
        continue;
      }

      return (event as any).approvalRequestId ?? (event.payload as any)?.approvalRequestId ?? null;
    }

    return null;
  }

  private async prepareRunExecutionContext(
    dto: CreateRunRequestDto,
    conversation: Conversation,
    runId: string,
    voice?: { admission: CreateVoiceRunRequest; trigger: Message; preview?: boolean; shadowHistory?: Message[] },
    execution?: ResolvedRunExecutionSettings,
    watcher?: { trigger?: Message; contextScope?: ContextScope; workflowRunId?: string; teamId?: string; teamRevision?: number },
    captureOwnerTurn?: true,
  ) {
    return measureLatency(this.loggerService, 'run.context', { runId, conversationId: dto.conversationId, model: dto.model }, async () => {
      const existingTrigger = watcher?.trigger ?? voice?.trigger;
      const startedAt = Date.now();
      const timings: Record<string, number> = {};

      const timeStep = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
        const stepStartedAt = Date.now();

        try {
          return await measureLatency(this.loggerService, 'run.prepare.' + name, { runId }, operation);
        } finally {
          timings[name] = Date.now() - stepStartedAt;
        }
      };

      // 1. Resolve conversation authority before storing request media.
      const requestMessage = MessageMapper.fromUserContentRequest(dto);

      this.assertSupportedRunMediaInput(requestMessage);
      const assistant = await timeStep(
        "resolveAssistantContext",
        () => this.resolveAssistantContext(dto.userId, conversation),
      );

      // 2. Model resolution
      const requestedModel = dto.model || conversation.model || assistant?.model;

      const contextScope = await this.scopes!.resolve(dto.userId, dto.conversationId, watcher?.contextScope);

      const interactive = (dto.origin ?? 'interactive') === 'interactive' && !watcher && conversation.purpose !== 'subagent';
      const identityConversationId = interactive ? dto.conversationId : undefined;
      const identityQuery = identityConversationId
        ? requestMessage.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ').slice(0, 512)
        : undefined;
      const dateQuestionAt = captureOwnerTurn && !voice && identityConversationId &&
        !contextScope.fresh && identityQuery && identityQuery.length <= 420 &&
        sourceText(requestMessage.content) === identityQuery.trim() ? startedAt : undefined;
      let memoryBase = '';
      const includeLearned = !watcher && conversation.purpose !== 'subagent';
      const instructionsPromise = this.resolveRunInstructions(dto, conversation, assistant, timeStep)
        .then(instructions => {
          memoryBase = instructions ?? '';
          return timeStep('composeMemoryInstructions', () => includeLearned
            ? this.memoryContextAppService.composeInstructions(dto.userId, instructions, contextScope, {
              includeLearned, conversationId: identityConversationId, identityQuery,
              ...(dateQuestionAt ? { dateQuestionAt } : {}),
            })
            : this.memoryContextAppService.composeInstructions(dto.userId,instructions,contextScope,{includeLearned:false}));
        });
      // Both modes start from canonical history. Only the budgeting step differs.
      // Each watcher Run has its own saved instruction and evidence. The originating
      // conversation supplies its model, memory, permissions and visible receipt.
      const readText = this.budgetedHistoryReader();
      const deferHistory = !!dto.conversationId && !watcher && !voice && !dto.imageEditSelection
        && !dto.audioUnderstanding && !dto.videoUnderstanding && !dto.fastMode
        && requestMessage.content.every(item => item.type === 'text') && !!readText;
      const messageHistoryPromise = dto.conversationId && !watcher && !deferHistory
        ? timeStep("getRecentConversationMessages", async () => voice?.shadowHistory ?? this.messageRepository.getMessages(dto.conversationId))
        : Promise.resolve([] as Message[]);
      const [model, resolvedInstructions, initialHistory] = await Promise.all([
        timeStep(
          "resolveModel",
          () => this.resolveAvailableRunModel(requestedModel),
        ),
        instructionsPromise,
        messageHistoryPromise,
      ]);

      const provider = execution?.durable || dto.imageEditSelection ? await this.validateRunModelRoute(model) : undefined;

      const trigger = existingTrigger ?? requestMessage;
      let messageHistory = initialHistory;
      let mediaModel = dto.fastMode || dto.audioUnderstanding || dto.videoUnderstanding || hasChatAttachment(trigger) || messageHistory.some(hasRecording)
        ? await this.modelService.getModelInfo?.(model)
        : undefined;
      assertRecordingSupport(trigger, mediaModel?.inputModalities);
      assertAttachmentLimits(trigger, mediaModel?.inputLimits);
      if (dto.fastMode && !mediaModel?.supportsFastMode) {
        throw new AppError(422, 'Fast mode is unavailable for this model.', { code: 'unsupported_fast_mode' });
      }
      if (dto.audioUnderstanding && (!mediaModel?.inputLimits?.audioSegmentSeconds ||
        trigger.content.filter(item => item.type === 'audio').length !== 1)) {
        throw new AppError(422, 'Audio review requires one new recording and a compatible model.', { code: 'unsupported_audio_review' });
      }
      let videoUnderstanding = resolveVideoUnderstanding(
        trigger, messageHistory, mediaModel?.videoUnderstanding, dto.videoUnderstanding,
      );

      // 3. Settings
      const inheritedSettings: LLMSettings | undefined = dto.settings
        ? LLMSettingsMapper.toDomain(dto.settings)
        : conversation.settings;
      const settings = voice?.admission.reasoningEffort
        ? { ...inheritedSettings, reasoningEffort: voice.admission.reasoningEffort } : inheritedSettings;

      await measureLatency(this.loggerService, 'dependency.modelService.validateSettings', {}, () => this.modelService.validateSettings?.(model, settings));

      // 4. Resolve immutable instructions for this Run.
      let instructions = resolvedInstructions;

      const reconciliation = voice?.admission.reconcilesRunIds?.length ? await timeStep("voiceReconciliation", () =>
        voiceRunReconciliation(
          voice.admission,
          this.runRepository,
          this.voiceSessions,
          this.voiceOperations,
          this.messageRepository,
          this.runRecoverySnapshotService
        )) : undefined;

      instructions = applyVoiceRunScope(instructions, voice?.admission, reconciliation?.evidence);
      const workflowTeam = watcher?.workflowRunId && watcher.teamId;
      if (workflowTeam && (!conversation.delegation?.enabled || conversation.delegation.mode !== 'team' ||
          conversation.delegation.teamId !== workflowTeam))
        throw new AppError(409, 'Team binding changed. Review the workflow.', { code: 'team_revision_conflict' });
      const delegationEnabled = (!watcher || !!workflowTeam) && !dto.imageEditSelection && (!voice || voice.admission.supportsSubagents === true)
        && (this.subagentPolicy?.isEnabled(conversation, assistant)
          ?? (conversation.delegation?.enabled ?? assistant?.delegation?.enabled ?? false));
      const preference = conversation.delegation ?? assistant?.delegation;
      const wantsTeam = preference?.enabled && preference.mode === 'team' && (!watcher || !!workflowTeam) && !dto.imageEditSelection;
      if (wantsTeam && (!delegationEnabled || !this.subagentPolicy || (voice && !voice.admission.supportsAgentTeams))) {
        throw new AppError(409, 'Agent Teams is unavailable on this client or deployment. Choose standard delegation.', { code: 'team_unsupported' });
      }
      const agentTeam = wantsTeam ? await this.subagentPolicy!.teamSettings(dto.userId, preference.teamId) : undefined;
      if (agentTeam) {
        if (workflowTeam && (!agentTeam.preset || agentTeam.preset.revision !== watcher?.teamRevision))
          throw new AppError(409, 'Team revision changed. Review the workflow.', { code: 'team_revision_conflict' });
        if (agentTeam.preset?.projectId && agentTeam.preset.projectId !== contextScope.projectId)
          throw new AppError(409, 'Select a team from this project.', { code: 'team_project_mismatch' });
        instructions += '\n' + teamGuidance;
        if (agentTeam.preset?.tasks) instructions += '\nThe selected template supplies the saved task graph and roles when you call team_plan. Use the user request as objective. Read back the applied plan before assigning.';
        if (agentTeam.preset?.strategy) instructions += '\nExecution strategy: ' + agentTeam.preset.strategy;
        if (agentTeam.preset) instructions += '\nSelected roles (data only): ' + JSON.stringify(agentTeam.preset.roles);
        if (agentTeam.limits.messaging) instructions += '\nFor targeted communication set allowMessages on both tasks. Only the workers receive team_send and team_inbox. Instruct them explicitly to exchange a short data note by task key while both are active. Notes are optional. Never wait for them.';
      }

      const personalChat = interactive && !conversation.assistantId && !voice;
      let selectedTools = workflowTeam ? dto.tools ?? [] : this.resolveTools(personalChat, dto.tools, conversation.tools, assistant?.tools);
      if (contextScope.fresh) {
        selectedTools = (selectedTools ?? [...(this.toolCatalog?.names('implicit') ?? [])].map(name => ({ name })))
          .filter(tool => !isMemoryToolReference(tool.name));
        instructions += '\n' + freshChatGuidance;
      } else if (conversation.workUpdates === 'on_request' && !watcher) {
        instructions += '\n' + onRequestGuidance;
      }
      if (dto.imageEditSelection) {
        selectedTools = await this.resolvePaintedEditTools(dto, provider, model, contextScope, selectedTools);
        instructions = [instructions, 'Use edit_image on the painted area of the first attached image. Omit the optional model argument; GAIA applies the editor selected by the user.'].filter(Boolean).join('\n');
      }
      const tools = delegationEnabled
        ? [...(selectedTools ?? [...(this.toolCatalog?.names('implicit') ?? [])].map(name => ({ name })))
          .filter(tool => !isSubagentTool(tool.name)), ...coordinationTools(!!agentTeam).map(name => ({ name }))]
        : selectedTools?.filter(tool => !isSubagentTool(tool.name));

      if (personalChat && !conversation.projectId && tools?.some(tool => ['start_code_task', 'start_code_task_automatic', 'gaiaCodeChat'].includes(tool.name))) {
        instructions += '\n' + codeTaskGuidance;
      }
      const delegationTools = delegationEnabled
        ? [...(this.toolCatalog?.resolveFunctions?.((tools ?? []).map(tool => tool.name))
          ?? new Set((tools ?? []).map(tool => tool.name)))].map(name => ({ name }))
        : undefined;

      // 5. Materialize the trigger only after access and execution inputs are valid.
      const internalMessage: Message = existingTrigger ?? {
        ...requestMessage,
        content: await timeStep(
          "storeTriggerMedia",
          () => this.contentMediaService.storeContentMedia(requestMessage.content, {
            userId: dto.userId,
            conversationId: dto.conversationId,
            runId,
            messageId: requestMessage.id,
            maxVideoUploadBytes: videoUnderstanding?.execution === 'server'
              ? mediaModel?.videoUnderstanding?.maxHostedVideoBytes : mediaModel?.inputLimits?.maxVideoUploadBytes,
            maxAudioUploadBytes: mediaModel?.inputLimits?.maxAudioUploadBytes,
            audioEndSeconds: dto.audioUnderstanding?.endSeconds,
            scope: "trigger",
          }),
        ),
      };
      const budget = {
        tools, settings, preserveProjection: execution?.defaultContextBudget,
        contextWindowTokens: admissionContextWindow(execution),
      };
      const textHistory = deferHistory ? await timeStep("getPlainTextHistory", async () =>
        this.messageContextService.trimPlainTextHistory?.(
          dto.userId, internalMessage, instructions || "", model, budget,
          accept => readText(dto.conversationId, accept),
        )) : undefined;
      if (deferHistory && !textHistory) {
        messageHistory = await timeStep("getRecentConversationMessages", () => this.messageRepository.getMessages(dto.conversationId));
        if (messageHistory.some(hasRecording)) {
          mediaModel = await this.modelService.getModelInfo?.(model);
          videoUnderstanding = resolveVideoUnderstanding(trigger, messageHistory, mediaModel?.videoUnderstanding);
        }
      }
      // The synthetic trigger already includes the following captions in speech order.
      const caption = voice?.admission.firstToolProposal?.caption ?? voice?.admission.caption;
      const following = new Set(caption?.following?.filter(part => !part.assistantTextHash).map(part => part.messageId));
      const planningTrigger = voice?.preview || voice?.admission.firstToolProposal ? existingTrigger : undefined;
      const historicalMessages = messageHistory.filter(message => !existingTrigger
        || message.id !== existingTrigger.id && !(message.id && following.has(message.id))
          && !isLaterVoiceAcknowledgment(message, planningTrigger));
      const projectedHistory = execution?.durable
        ? await this.projectHistoricalMessages(dto.conversationId, historicalMessages, tools)
        : historicalMessages;
      // Image-edit tools can introduce image inputs only when history is projected.
      const historyModel = mediaModel ?? (projectedHistory.some(hasChatAttachment)
        ? await this.modelService.getModelInfo?.(model) : undefined);
      const executionMessageHistory = [
        ...projectMediaHistory(projectedHistory, historyModel?.inputModalities, historyModel?.inputLimits, trigger),
        internalMessage
      ];

      // 6. Trim to context limit (instructions must be string, not undefined)
      const trimmedMessageHistory = textHistory ?? await timeStep(
        "trimToContextLimit",
        () => this.messageContextService.trimToContextLimit(
          dto.userId,
          executionMessageHistory,
          instructions || "",
          model,
          budget,
        ),
      );

      this.loggerService.info('[RunAppService] prepareRunExecutionContext timing', {
        userId: dto.userId,
        conversationId: dto.conversationId,
        hasPrompt: !!dto.prompt,
        hasAssistant: !!conversation.assistantId,
        model,
        ...(textHistory ? { boundedHistory: true } : { originalMessageCount: executionMessageHistory.length }),
        trimmedMessageCount: trimmedMessageHistory.length,
        timings,
        durationMs: Date.now() - startedAt,
      });

      return {
        internalMessage,
        deferAudio: !!mediaModel?.inputLimits?.audioSegmentSeconds,
        videoUnderstanding,
        model,
        settings,
        tools,
        contextScope,
        instructions: instructions || "",
        storedMemory: prepareMemoryRange(
          instructions || "", resolvedInstructions, memoryBase, includeLearned, identityConversationId, identityQuery, dateQuestionAt,
        ),
        subagentCoordination: delegationEnabled ? true as const : undefined,
        agentTeam,
        delegationTools,
        priorWorkUnexecuted: reconciliation?.priorWorkUnexecuted,
        trimmedMessageHistory
      };

    });
  }

  private assertSupportedExecutionVersion(settings?: ResolvedRunExecutionSettings): void {
    if (settings?.version !== undefined && settings.version !== 1) {
      throw new AppError(409, 'This execution snapshot requires a compatible backend version.', { code: 'run_execution_version_unsupported' });
    }
  }

  private async resolvePaintedEditTools(
    dto: CreateRunRequestDto, provider: LLMProvider | undefined, model: string, scope: ContextScope, tools: ToolReference[] | undefined,
  ): Promise<ToolReference[]> {
    const selection = dto.imageEditSelection!;
    const firstSource = dto.content.find(item => item.type === 'image');
    if (firstSource?.mediaId !== selection.maskSourceMediaId
      || dto.content.some(item => item.type === 'image' && item.mediaId === selection.maskMediaId)) {
      throw new AppError(422, 'The painted selection must match the first attached image.', { code: 'image_edit_mask_source_mismatch' });
    }
    const info = await this.modelService.getModelInfo?.(model);
    if (!provider || !supportsPaintedImageEditing(provider, model, info)) {
      throw new AppError(422, 'Choose a chat model that supports approved image editing tools.', { code: 'image_edit_mask_route_unsupported' });
    }
    const selected = tools?.filter(tool => isImageEditingToolName(tool.name)) ?? [{ name: 'edit_image' }];
    const allowed = await this.toolAvailability?.resolveForUser(dto.userId, selected, undefined, scope);
    if (!allowed?.some(tool => tool.name === 'edit_image')) {
      throw new AppError(422, 'Enable the image editing tool for this chat.', { code: 'image_edit_tool_unavailable' });
    }
    if (!this.imageEditing) throw new AppError(503, 'Image editing is unavailable.', { code: 'image_edit_unavailable' });
    try {
      await this.imageEditing.validateMaskSelection(dto.userId, selection);
    } catch (error) {
      if (error instanceof ImageEditingError) throw new AppError(error.statusCode, error.message, { code: error.code });
      throw error;
    }
    return [{ name: 'edit_image' }];
  }

  private async validateRunModelRoute(model: string): Promise<LLMProvider> {
    if (!this.executionProviders) {
      throw new AppError(503, 'The Run model registry is unavailable.', { code: 'run_model_registry_unavailable' });
    }
    return this.executionProviders.getLlmProviderForModel(model);
  }

  private resolveExecutionSettings(dto: CreateRunRequestDto, now: number): ResolvedRunExecutionSettings {
    if (dto.workspaceIds && (dto.workspaceIds.length > 20 || new Set(dto.workspaceIds).size !== dto.workspaceIds.length)) {
      throw new AppError(422, 'Attach at most 20 distinct workspaces.', { code: 'invalid_workspace_attachment' });
    }

    return captureRunExecutionSettings(dto.execution, this.executionConfig, now);
  }

  private async resolveAvailableRunModel(requestedModel?: string): Promise<string> {
    const model = requestedModel ?? this.modelService.getDefaultModel();

    if (!model
      || !(await measureLatency(this.loggerService, 'dependency.modelService.isValidModel', {}, () => this.modelService.isValidModel(model)))) {
      throw new AppError(422, "The selected model is not available. Choose an available model and try again.", {
        code: "run_model_unavailable",
      });
    }

    return model;
  }

  private assertSupportedRunMediaInput(message: Message<MessageContentInput>): void {
    if (message.content.some(item => item.type === "document")) {
      throw createAIExecutionFailure("unsupported_media_input");
    }
  }

  private async resolveRunInstructions(
    dto: CreateRunRequestDto,
    conversation: Conversation,
    assistant: Assistant | null,
    timeStep: <T>(name: string, operation: () => Promise<T>) => Promise<T>,
  ): Promise<string | undefined> {
    const renderedPrompt = dto.prompt
      ? await timeStep(
        "generatePromptText",
        () => this.promptsAppService.generatePromptText(
          dto.prompt!.id,
          dto.userId,
          dto.prompt!.variables || {},
        ),
      )
      : undefined;

    return timeStep('resolveInstructions', () => this.instructionResolver.resolve({
      userId: dto.userId,
      conversationId: dto.conversationId,
      renderedPrompt,
      explicitInstructions: dto.instructions,
      resolvedConversation: conversation,
      resolvedAssistant: assistant,
    }));
  }

  private async resolveAssistantContext(
    userId: string,
    conversation: Conversation,
  ): Promise<Assistant | null> {
    if (!conversation.assistantId) {
      return null;
    }

    const assistant = await this.assistantService.getAssistantForUser(conversation.assistantId, userId);

    if (!assistant) {
      throw new AppError(409, "The Assistant associated with this Conversation is no longer available.", {
        code: "run_assistant_unavailable",
      });
    }

    return assistant;
  }

  private budgetedHistoryReader() {
    if (this.executionConfig?.getOptionalBoolean('conversationNavigation.budgetedHistory') === false) return undefined;
    return this.messageRepository.getPlainTextHistory?.bind(this.messageRepository);
  }

  private async projectHistoricalMessages(conversationId: string, messages: Message[], tools?: ToolReference[]): Promise<Message[]> {
    const hasInvocations = messages.some(message => message.role === 'assistant'
      && message.content.some(item => item.type === 'tool_invocation'));
    const runs = hasInvocations ? await this.runRepository.listByConversation(conversationId, 50) : [];

    return projectConversationHistory(messages, runs, tools?.some(tool => isImageEditingToolName(tool.name)) ?? false);
  }

  private resolveTools(
    personalChat: boolean,
    requestedTools?: ToolReference[] | null,
    conversationTools?: ToolReference[] | null,
    assistantTools?: ToolReference[] | null,
  ): ToolReference[] | undefined {
    if (personalChat && requestedTools != null) return requestedTools;

    const inherited = requestedTools ?? conversationTools ?? assistantTools;
    return inherited ? inheritedToolSelection(inherited, this.toolCatalog) : undefined;
  }

  private async appendAndPublish(event: RunEvent, run?: Run): Promise<void> {
    this.loggerService.debug("[RunAppService] Appending and publishing run event", {
      runId: event.runId,
      sequence: event.sequence,
      type: event.type
    });

    await this.runEventRepository.append(event);
    await this.publishPersistedEvent(event, run);
  }

  private async publishPersistedEvent(event: RunEvent, run?: Run): Promise<void> {
    void this.runLiveEventBuffer.acknowledgePersisted(event.runId, event.sequence).catch((error: any) => {
      this.loggerService.warn("[RunAppService] Failed to acknowledge persisted live run event buffer entry", {
        runId: event.runId,
        sequence: event.sequence,
        type: event.type,
        error: error?.message || String(error),
      });

    });

    await Promise.all([
      this.runEventBus.publish(event),
      ...(run ? [this.runRecoveryProjectionService.applyEvent(run, event)] : []),
    ]);
  }

  private async decideRunApproval(
    runId: string,
    approvalRequestId: string,
    userId: string,
    decision: "approved" | "rejected",
    audit?: RunApprovalDecisionAuditInput,
  ): Promise<void> {
    return measureLatency(this.loggerService, 'run.approval.decision', { runId }, async () => {
      const run = await this.runRepository.getById(runId);

      if (!run || run.userId !== userId) {
        throw new Error("Run not found");
      }

      if (run.cancelRequestedAt || ['completed', 'failed', 'cancelled'].includes(run.status)) {
        throw new Error('Run approval is unavailable after cancellation or completion');
      }

      if (!this.runApprovalService) {
        throw new Error("Run approval service is not available");
      }

      const step = <T>(name: string, operation: () => Promise<T>) =>
        measureLatency(this.loggerService, 'run.approval.' + name, { runId }, operation);

      const [snapshot, latestPersistedSequence] = await Promise.all([
        step('snapshot', () => this.runExecutionSnapshotRepository.getByRunId(runId)),
        step('latestSequence', () => latestRunEventSequence(this.runEventRepository, runId)),
      ]);

      if (!snapshot) {
        throw new Error("Run execution snapshot not found");
      }

      await step('initializeSequence', () => this.runEventSequenceGenerator.initialize(runId, latestPersistedSequence));

      if (decision === 'approved') {
        if (snapshot.input.voice !== undefined)
          await step('voiceAuthority', async () => this.voiceGuard?.assertCurrent(runId, userId, { recordingApproval: true }));
        else
          await step('voiceAuthority', async () => this.voiceGuard?.assertCurrent(runId, userId));
      }

      const recordDecision = async () => {
        const saved = decision === "approved"
          ? await step('recordDecision', () => this.runApprovalService!.approve(runId, approvalRequestId, userId, audit))
          : await step('recordDecision', () => this.runApprovalService!.reject(runId, approvalRequestId, userId, audit));

        // Record only accepted decisions and keep their log on the approval span, before any requeue.
        recordTelemetry(() => {
          const elapsed = saved.decidedAt && saved.createdAt
            ? saved.decidedAt.getTime() - saved.createdAt.getTime()
            : Number.NaN;
          const waitMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;

          recordTelemetry(() => this.traces?.observeApproval?.({
            runId, traceContext: snapshot.input.traceContext, decision, waitMs, gatedCalls: saved.gatedToolCalls.length,
          }));

          this.metricsService.incrementCounter('run_approval_decisions_total', 1, { decision });
          if (waitMs != null) this.metricsService.recordHistogram('run_approval_wait_ms', waitMs, { decision });
        });

        return saved;
      };

      const request = await (this.traces?.stage?.('approval', recordDecision, snapshot.input) ?? recordDecision());
      const voice = snapshot.input.voice;

      const control = voice !== undefined
        ? await step('taskControl', async () => this.voiceSessions?.taskControl(voice.sessionId, userId, voice.taskId)) : undefined;

      run.status = control?.hold ? 'running' : 'queued';
      run.statusDetail = control?.hold ? 'waiting_for_voice_context' : undefined;
      run.updatedAt = new Date();

      const persistedRun = await step('persistRun', () => this.runRepository.update(run));

      if (audit?.voiceChildAuthority && (persistedRun.cancelRequestedAt
        || !['queued', 'running'].includes(persistedRun.status)))
        throw new AppError(409, 'The child task is no longer accepting a voice decision.', { code: 'voice_task_superseded' });

      await step('publishDecision', async () => {
        if (request.decisionEvent) return this.publishPersistedEvent(request.decisionEvent, run);
        // Custom stores can still implement the original request-only contract.
        const sequence = await this.runEventSequenceGenerator.next(runId);
        await this.appendAndPublish(approvalDecisionEvent(request, decision, uuidv4(), sequence), run);
      });
      await step(
        'publishInvocations',
        async () => this.invocationLifecycle?.publish(runId, request.gatedToolCalls.map(call => call.providerCallId), decision)
      );
      await step('resolveNotification', () => this.toolApprovalNotificationService.resolveApprovalNotification({
        userId,
        approvalRequestId: request.id,
        decision,
      }));

      if (control?.hold) {
        await this.appendAndPublish({
          id: uuidv4(),
          runId,
          sequence: await this.runEventSequenceGenerator.next(runId),
          type: 'run.waiting_for_voice_context',
          payload: {
            taskId: control.taskId,
            holdId: control.hold.id,
            question: control.hold.question,
            checkpointId: request.checkpointId
          },
          createdAt: new Date()
        }, run);

        return;
      }

      if (audit?.voiceChildAuthority)
        await step('childVoiceAuthority', () => this.runApprovalService!.assertVoiceChildApprovalAuthority(
          runId, approvalRequestId, userId, decision, audit.voiceChildAuthority!));

      await this.runOrchestrator.dispatchRun(snapshot.input, {
        dispatchClass: "interactive",
        approvalRequestId: request.id,
      });

    });
  }

  private async failRunDispatch(runId: string, error: any): Promise<void> {
    const failure = classifyAIExecutionFailure(error);

    this.loggerService.error("[RunAppService] Failed to dispatch run", {
      runId,
      code: failure.code,
      category: failure.category,
    });

    // Absent capability or lost ownership never grants terminal mutation authority.
    if (!this.processingLeases?.getMutationAuthority) return;

    const ownerId = `api-dispatch-failure:${uuidv4()}`;
    let acquired = false;

    try {
      acquired = await this.processingLeases.tryAcquire(runId, ownerId);
      if (acquired) await this.failQueuedDispatch(runId, ownerId, failure);
    } catch {
      // Preserve the original admission exception and leave non-authoritative state untouched.
      this.loggerService.warn('[RunAppService] Dispatch failure settlement deferred without execution authority', { runId });
    } finally {
      if (acquired) {
        await this.processingLeases.release(runId, ownerId).catch(() => {
          this.loggerService.warn('[RunAppService] Dispatch failure lease release deferred', { runId });
        });
      }
    }
  }

  private async failQueuedDispatch(runId: string, ownerId: string, failure: ReturnType<typeof classifyAIExecutionFailure>): Promise<void> {
    const current = await this.runRepository.getById(runId);

    if (current?.status !== 'queued') return;

    const authority = await this.processingLeases!.getMutationAuthority!(runId, ownerId);
    const failedRun = await this.runRepository.update({
      ...current, status: 'failed', statusDetail: undefined, errorMessage: failure.message,
      errorCode: failure.code, errorRetryable: failure.retryable, updatedAt: new Date(),
    }, authority);

    if (failedRun.status !== 'failed') return;

    const errorEvent: RunEvent = {
      id: uuidv4(),
      runId,
      sequence: await this.runEventSequenceGenerator.next(runId),
      type: "run.failed",
      payload: {
        runId,
        error: failure.message,
        code: failure.code,
        retryable: failure.retryable,
      },
      createdAt: new Date()
    };

    await this.appendAndPublish(errorEvent, failedRun);
    await this.runEventSequenceGenerator.clear(runId);
  }
}
