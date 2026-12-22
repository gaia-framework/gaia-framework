import type { ToolSelectionCatalog } from '../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { inheritedToolSelection } from '../../../domain/services/tools/InheritedToolSelection.js';
import { resolveVideoUnderstanding } from '../runs/VideoUnderstandingPolicy.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { inject, injectable, optional } from "inversify";
import type { WebRetrievalService } from '../../../domain/ports/services/WebRetrievalService.js';
import { ConfigService } from '@gaia-framework/config';
import type { LLMProviderRegistry } from '../../../domain/ports/ai/llm/LLMProviderRegistry.js';
import { captureRunExecutionSettings } from '../runs/CaptureRunExecutionSettings.js';
import { assertAttachmentLimits, assertRecordingSupport, hasChatAttachment, projectMediaHistory } from '../../../domain/services/chat/ChatMediaInputPolicy.js';
import { projectConversationHistory } from '../../../domain/services/chat/ConversationHistoryProjection.js';
import { isImageEditingToolName } from '../../../domain/services/media/ImageReferencePolicy.js';
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { Message } from "../../../domain/models/messages/Message.js";
import { Run } from "../../../domain/models/runs/Run.js";
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import { TaskDefinition, TaskRunPayload } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";
import { ConversationRepository } from "../../../domain/ports/repositories/conversations/ConversationRepository.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { MessageContextService } from "../../../domain/services/chat/MessageContextService.js";
import { admissionContextWindow, type ModelService } from "../../../domain/services/models/ModelService.js";
import { RunEventBus } from "../../../domain/services/runs/RunEventBus.js";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";
import { RunIntakePolicy } from "../../../domain/services/runs/RunIntakePolicy.js";
import { RunOrchestrator } from "../../../domain/services/runs/RunOrchestrator.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { InstructionResolver } from '../instructions/InstructionResolver.js';
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { classifyAIExecutionFailure } from "../../../domain/errors/AIExecutionFailure.js";

@injectable()
export class ScheduledRunDispatchService {
  private static readonly RUN_ID_NAMESPACE = "b96ebf24-b399-4675-b153-125e1f7b6c67";
  private static readonly TRIGGER_MESSAGE_NAMESPACE = "5bc87767-ae90-46fb-81b3-1092f9cebd75";

  constructor(
    @inject(CoreTypes.RunRepository) private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunEventRepository) private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository)
    private readonly runExecutionSnapshotRepository: RunExecutionSnapshotRepository,
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationRepository)
    private readonly conversationRepository: ConversationRepository,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.RunOrchestrator) private readonly runOrchestrator: RunOrchestrator,
    @inject(CoreTypes.ModelService) private readonly modelService: ModelService,
    @inject(CoreTypes.InstructionResolver)
    private readonly instructionResolver: InstructionResolver,
    @inject(CoreTypes.MessageContextService)
    private readonly messageContextService: MessageContextService,
    @inject(CoreTypes.RunEventBus) private readonly runEventBus: RunEventBus,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunEventSequenceGenerator)
    private readonly runEventSequenceGenerator: RunEventSequenceGenerator,
    @inject(CoreTypes.RunIntakePolicy) private readonly runIntakePolicy: RunIntakePolicy,
    @inject(CoreTypes.ConfigService) private readonly executionConfig: ConfigService,
    @inject(CoreTypes.LLMProviderRegistry) private readonly executionProviders: LLMProviderRegistry,
    @inject(CoreTypes.WebRetrievalService) @optional() private readonly webRetrieval?: WebRetrievalService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
    @inject(CoreTypes.ToolSelectionCatalogFactory) private readonly getToolCatalog?: () => ToolSelectionCatalog,
  ) {}

  async dispatch(task: TaskDefinition, execution: TaskExecution, conversationId: string): Promise<{ runId: string; triggerMessageId: string; }> {
    const payload = this.ensureRunPayload(task);
    const conversation = await this.conversationRepository.getConversationById(conversationId);

    if (!conversation || conversation.userId !== task.userId) {
      throw new Error("Conversation not found or not owned by the scheduled task user");
    }

    const runId = uuidv5(execution.id, ScheduledRunDispatchService.RUN_ID_NAMESPACE);
    const triggerMessageId = uuidv5(execution.id, ScheduledRunDispatchService.TRIGGER_MESSAGE_NAMESPACE);
    const existingRun = await this.runRepository.getById(runId);

    if (existingRun) {
      return {
        runId: existingRun.id,
        triggerMessageId: existingRun.triggerMessageId,
      };
    }

    const contextScope = await this.scopes!.resolve(task.userId, conversationId);
    const now = new Date();
    const executionSettings = captureRunExecutionSettings(payload.execution, this.executionConfig, now.getTime());
    const model = await this.modelService.resolveModel(payload.model || conversation.model);
    await this.executionProviders.getLlmProviderForModel(model);
    await this.modelService.validateSettings?.(model, payload.settings);
    const tools = conversation.tools ? inheritedToolSelection(conversation.tools, this.getToolCatalog?.()) : undefined;

    const triggerMessage: Message = {
      id: triggerMessageId,
      role: "user",
      content: payload.content,
      timestamp: execution.startedAt,
      conversationId,
    };

    const instructions = await this.instructionResolver.resolve({
      userId: task.userId,
      conversationId,
      explicitInstructions: payload.instructions,
      resolvedConversation: conversation,
    }) ?? '';

    const messageHistory = await this.messageRepository.getMessages(conversationId);
    const historyWithoutTrigger = messageHistory.filter((message) => message.id !== triggerMessageId);
    const hasInvocations = historyWithoutTrigger.some(message => message.role === 'assistant'
      && message.content.some(item => item.type === 'tool_invocation'));
    const historicalRuns = hasInvocations ? await this.runRepository.listByConversation(conversationId, 50) : [];
    const projectedHistory = projectConversationHistory(historyWithoutTrigger, historicalRuns,
      tools?.some(tool => isImageEditingToolName(tool.name)) ?? false);
    const mediaModel = hasChatAttachment(triggerMessage) || projectedHistory.some(hasChatAttachment)
      ? await this.modelService.getModelInfo?.(model)
      : undefined;
    assertRecordingSupport(triggerMessage, mediaModel?.inputModalities);
    assertAttachmentLimits(triggerMessage, mediaModel?.inputLimits);

    const videoUnderstanding = resolveVideoUnderstanding(triggerMessage, projectedHistory, mediaModel?.videoUnderstanding);
    const inputHistory = [...projectMediaHistory(projectedHistory, mediaModel?.inputModalities, mediaModel?.inputLimits, triggerMessage), triggerMessage];
    const trimmedMessageHistory = await this.messageContextService.trimToContextLimit(
      task.userId,
      inputHistory,
      instructions,
      model,
      {
        settings: payload.settings,
        preserveProjection: executionSettings.defaultContextBudget,
        contextWindowTokens: admissionContextWindow(executionSettings),
        tools,
      },
    );

    const run: Run = {
      id: runId,
      conversationId,
      triggerMessageId,
      userId: task.userId,
      origin: "schedule",
      projectId: conversation.projectId ?? null,
      taskDefinitionId: task.id,
      taskExecutionId: execution.id,
      status: "queued",
      engineType: "native",
      createdAt: now,
      updatedAt: now,
    };

    const savedTriggerMessage = await this.runRepository.saveWithTrigger(run, triggerMessage);
    await this.conversationActivityService.recordMessageActivity(savedTriggerMessage, 'scheduled_task_message');
    this.metricsService.incrementCounter("runs_created_total", 1, {
      engine_type: run.engineType,
      origin: "schedule",
    });

    const startRunInput = {
      contextScope,
      runId,
      userId: task.userId,
      conversationId,
      triggerMessageId,
      model,
      settings: payload.settings,
      instructions,
      trimmedMessageHistory,
      ...(mediaModel?.inputLimits?.audioSegmentSeconds && { deferAudio: true }),
      ...(videoUnderstanding && { videoUnderstanding }),
      providerStreamingEnabled: payload.providerStreamingEnabled,
      ...(this.webRetrieval ? { webRetrievalPolicy: this.webRetrieval.snapshotPolicy() } : {}),
      execution: executionSettings,
      tools,
    };

    await this.runEventSequenceGenerator.initialize(runId, 0);

    try {
      await this.runExecutionSnapshotRepository.save(runId, startRunInput);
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

    await this.appendAndPublish(createdEvent);

    const intakeDecision = await this.runIntakePolicy.evaluateInteractiveDispatch();

    if (intakeDecision.action === "defer") {
      run.statusDetail = intakeDecision.statusDetail;
      run.updatedAt = new Date();
      await this.runRepository.update(run);

      return { runId, triggerMessageId };
    }

    try {
      const dispatchResult = await this.runOrchestrator.dispatchRun(startRunInput, {
        dispatchClass: intakeDecision.dispatchClass,
        queuedAt: now,
      });

      if (dispatchResult.executionId) {
        run.engineExecutionId = dispatchResult.executionId;
        run.updatedAt = new Date();
        await this.runRepository.update(run);
      }
    } catch (error: any) {
      await this.failRunDispatch(runId, error);

      throw error;
    }

    this.loggerService.info("[ScheduledRunDispatchService] Dispatched scheduled run", {
      taskId: task.id,
      executionId: execution.id,
      runId,
      conversationId,
    });

    return { runId, triggerMessageId };
  }

  private ensureRunPayload(task: TaskDefinition): TaskRunPayload {
    if (task.executionMode !== "run" || task.payload.kind !== "run") {
      throw new Error("Scheduled run dispatch requested for non-run task payload");
    }

    if (!task.payload.content || task.payload.content.length === 0) {
      throw new Error("Scheduled run task payload must include content");
    }

    return task.payload;
  }

  private async appendAndPublish(event: RunEvent): Promise<void> {
    await this.runEventRepository.append(event);
    await this.runEventBus.publish(event);
  }

  private async failRunDispatch(runId: string, error: any): Promise<void> {
    const failure = classifyAIExecutionFailure(error);
    const failedRun = await this.runRepository.getById(runId);

    if (!failedRun || ["completed", "failed", "cancelled"].includes(failedRun.status)) {
      return;
    }

    failedRun.status = "failed";
    failedRun.statusDetail = undefined;
    failedRun.errorMessage = failure.message;
    failedRun.errorCode = failure.code;
    failedRun.errorRetryable = failure.retryable;
    failedRun.updatedAt = new Date();
    await this.runRepository.update(failedRun);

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
      createdAt: new Date(),
    };

    await this.appendAndPublish(errorEvent);
    await this.runEventSequenceGenerator.clear(runId);
  }
}
