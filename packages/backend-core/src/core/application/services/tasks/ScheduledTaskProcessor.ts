import { inject, injectable } from "inversify";
import { v4 as uuidv4, v5 as uuidv5 } from "uuid";
import { Message } from "../../../domain/models/messages/Message.js";
import { TaskDefinition, TaskMessagePayload } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { TaskExecutionRepository } from "../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { NotificationAppService } from "../../../../shared/application/services/notifications/NotificationAppService.js";
import { ScheduledRunDispatchService } from "./ScheduledRunDispatchService.js";
import { ScheduledTaskConversationRoutingService } from "./ScheduledTaskConversationRoutingService.js";
import { ScheduledTaskDeliveryRouter } from "./ScheduledTaskDeliveryRouter.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ScheduledTaskWakeupService } from "./ScheduledTaskWakeupService.js";

@injectable()
export class ScheduledTaskProcessor {
  private static readonly MESSAGE_ID_NAMESPACE = "8eeb2a96-1670-4355-8c45-9ef7892ef7e4";

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.TaskExecutionRepository)
    private readonly taskExecutionRepository: TaskExecutionRepository,
    @inject(CoreTypes.MessageRepository)
    private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.ConversationActivityService)
    private readonly conversationActivityService: ConversationActivityService,
    @inject(CoreTypes.TaskScheduleService)
    private readonly taskScheduleService: TaskScheduleService,
    @inject(CoreTypes.ScheduledTaskConversationRoutingService)
    private readonly conversationRoutingService: ScheduledTaskConversationRoutingService,
    @inject(CoreTypes.ScheduledTaskDeliveryRouter)
    private readonly deliveryRouter: ScheduledTaskDeliveryRouter,
    @inject(CoreTypes.ScheduledRunDispatchService)
    private readonly scheduledRunDispatchService: ScheduledRunDispatchService,
    @inject(CoreTypes.ScheduledTaskWakeupService)
    private readonly scheduledTaskWakeupService: ScheduledTaskWakeupService,
    @inject(SharedTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
  ) {}

  async process(task: TaskDefinition, abortSignal?: AbortSignal): Promise<void> {
    if (task.status !== "active") {
      return;
    }

    while (true) {
      abortSignal?.throwIfAborted();
      const scheduledFor = task.nextTriggerAt;
      if (await this.skipWhenPriorRunIsActive(task, scheduledFor, abortSignal)) return;
      const execution = await this.getOrCreateExecution(task, scheduledFor);

      if (["completed", "cancelled", "skipped"].includes(execution.status)) {
        const shouldContinue = await this.reconcileSettledExecution(task, execution, abortSignal);
        if (shouldContinue) continue;
        return;
      }

      try {
        abortSignal?.throwIfAborted();
        await this.processExecutionByMode(task, execution, abortSignal);
        return;
      } catch (error: any) {
        abortSignal?.throwIfAborted();
        if (!await this.recordExecutionFailure(task, execution, error)) return;
        throw error;
      }
    }
  }

  private async skipWhenPriorRunIsActive(
    task: TaskDefinition,
    scheduledFor: Date,
    abortSignal?: AbortSignal,
  ): Promise<boolean> {
    if (task.executionMode !== "run") return false;
    const running = await this.taskExecutionRepository.getRunningByTask(task.id);
    if (!running || running.scheduledFor.getTime() === scheduledFor.getTime()) return false;
    await this.skipOccurrenceToDueActiveRun(task, scheduledFor, abortSignal);
    return true;
  }

  private async getOrCreateExecution(task: TaskDefinition, scheduledFor: Date): Promise<TaskExecution> {
    const existing = await this.taskExecutionRepository.getByTaskAndScheduledFor(task.id, scheduledFor);
    if (existing) return existing;
    const now = new Date();
    return this.taskExecutionRepository.createOrGet({
      id: uuidv4(),
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: task.executionMode,
      status: "running",
      scheduledFor,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
      deliveryChannels: task.deliveryChannels,
    });
  }

  private async processExecutionByMode(
    task: TaskDefinition,
    execution: TaskExecution,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    if (task.executionMode === "message") {
      await this.processMessageExecution(task, execution, abortSignal);
      return;
    }
    await this.processRunExecution(task, execution, abortSignal);
  }

  private async recordExecutionFailure(
    task: TaskDefinition,
    execution: TaskExecution,
    error: unknown,
  ): Promise<boolean> {
    const completedAt = new Date();
    const errorMessage = this.getErrorMessage(error);
    const failedExecution = await this.updateExecutionIfCurrent({
      ...execution,
      status: "failed",
      errorMessage,
      completedAt,
      updatedAt: completedAt,
    });
    if (!failedExecution) return false;

    const failedTask = await this.updateTaskIfCurrent({
      ...task,
      status: task.schedule.recurrenceRule ? task.status : "failed",
      lastErrorMessage: failedExecution.errorMessage,
      updatedAt: new Date(),
    });
    if (!failedTask) return false;
    await this.scheduledTaskWakeupService.scheduleTask(failedTask);
    await this.notifyMessageExecutionFailure(failedTask, failedExecution);
    this.loggerService.error("[ScheduledTaskProcessor] Scheduled task execution failed", {
      taskId: failedTask.id,
      executionId: failedExecution.id,
      error: failedExecution.errorMessage,
    });
    return true;
  }

  private getErrorMessage(error: unknown): string {
    if (
      error
      && typeof error === "object"
      && "message" in error
      && typeof error.message === "string"
      && error.message
    ) {
      return error.message;
    }
    return String(error);
  }

  private async notifyMessageExecutionFailure(task: TaskDefinition, execution: TaskExecution): Promise<void> {
    if (task.executionMode !== "message") return;
    await this.createScheduledTaskNotification(task.userId, {
      type: "scheduled_task.failed",
      title: "Scheduled task failed",
      preview: `Scheduled task ${task.id} failed: ${execution.errorMessage}`,
      priority: "high",
      sourceType: "scheduled_task",
      sourceId: task.id,
      metadata: {
        taskId: task.id,
        executionId: execution.id,
        status: execution.status,
        errorMessage: execution.errorMessage,
      },
    }, "message_failure");
  }

  private async processMessageExecution(task: TaskDefinition, execution: TaskExecution, abortSignal?: AbortSignal): Promise<void> {
    const payload = this.ensureMessagePayload(task);
    const conversationId = await this.conversationRoutingService.resolveConversation(task);
    abortSignal?.throwIfAborted();
    const message = await this.saveScheduledAssistantMessage(execution, conversationId, payload.content, execution.startedAt);

    abortSignal?.throwIfAborted();
    await this.deliveryRouter.deliver({
      executionId: execution.id,
      taskDefinitionId: task.id,
      userId: task.userId,
      conversationId,
      message,
      channels: task.deliveryChannels,
    });

    abortSignal?.throwIfAborted();
    execution.status = "completed";
    execution.messageId = message.id;
    execution.completedAt = new Date();
    execution.updatedAt = new Date();
    const completedExecution = await this.updateExecutionIfCurrent(execution);
    if (!completedExecution) {
      return;
    }
    execution = completedExecution;

    abortSignal?.throwIfAborted();
    const postState = this.taskScheduleService.buildPostExecutionState(task, execution.scheduledFor);
    task.status = postState.status;
    task.lastTriggeredAt = postState.lastTriggeredAt;
    task.updatedAt = postState.updatedAt;
    task.lastErrorMessage = undefined;
    if (postState.nextTriggerAt) {
      task.nextTriggerAt = postState.nextTriggerAt;
    }
    const completedTask = await this.updateTaskIfCurrent(task);
    if (!completedTask) {
      return;
    }
    task = completedTask;
    await this.scheduledTaskWakeupService.scheduleTask(task);

    abortSignal?.throwIfAborted();
    await this.createScheduledTaskNotification(task.userId, {
      type: "scheduled_task.completed",
      title: "Scheduled task completed",
      preview: `Scheduled task ${task.id} finished successfully.`,
      priority: "normal",
      sourceType: "scheduled_task",
      sourceId: task.id,
      metadata: {
        taskId: task.id,
        executionId: execution.id,
        messageId: message.id,
        conversationId,
        status: execution.status,
      },
      action: {
        type: "open_conversation",
        targetId: conversationId,
        label: "Open conversation",
      },
    }, "message_completion");

    this.loggerService.info("[ScheduledTaskProcessor] Completed scheduled message task", {
      taskId: task.id,
      executionId: execution.id,
      messageId: message.id,
      conversationId,
    });
  }

  private async processRunExecution(task: TaskDefinition, execution: TaskExecution, abortSignal?: AbortSignal): Promise<void> {
    const conversationId = await this.conversationRoutingService.resolveConversation(task);
    abortSignal?.throwIfAborted();
    const { runId } = await this.scheduledRunDispatchService.dispatch(task, execution, conversationId);

    abortSignal?.throwIfAborted();
    execution.status = "awaiting_run";
    execution.runId = runId;
    execution.updatedAt = new Date();
    const awaitingExecution = await this.updateExecutionIfCurrent(execution);
    if (!awaitingExecution) {
      return;
    }
    execution = awaitingExecution;

    abortSignal?.throwIfAborted();
    const postState = this.taskScheduleService.buildPostExecutionState(task, execution.scheduledFor);
    task.lastTriggeredAt = postState.lastTriggeredAt;
    task.lastRunId = runId;
    task.updatedAt = postState.updatedAt;
    task.lastErrorMessage = undefined;
    task.status = postState.status;
    if (postState.nextTriggerAt) {
      task.nextTriggerAt = postState.nextTriggerAt;
    }
    const dispatchedTask = await this.updateTaskIfCurrent(task);
    if (!dispatchedTask) {
      return;
    }
    task = dispatchedTask;
    await this.scheduledTaskWakeupService.scheduleTask(task);

    this.loggerService.info("[ScheduledTaskProcessor] Dispatched scheduled run task", {
      taskId: task.id,
      executionId: execution.id,
      runId,
      conversationId,
    });
  }

  private async skipOccurrenceToDueActiveRun(task: TaskDefinition, scheduledFor: Date, abortSignal?: AbortSignal): Promise<void> {
    abortSignal?.throwIfAborted();
    const execution = await this.taskExecutionRepository.getByTaskAndScheduledFor(task.id, scheduledFor);
    if (!execution) {
      await this.taskExecutionRepository.createOrGet({
        id: uuidv4(),
        taskDefinitionId: task.id,
        userId: task.userId,
        executionMode: task.executionMode,
        status: "skipped",
        scheduledFor,
        startedAt: new Date(),
        completedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
        deliveryChannels: task.deliveryChannels,
        skipReason: "skip_if_running",
      });
    } else if (execution.status !== "skipped") {
      execution.status = "skipped";
      execution.skipReason = "skip_if_running";
      execution.completedAt = new Date();
      execution.updatedAt = new Date();
      const skippedExecution = await this.updateExecutionIfCurrent(execution);
      if (!skippedExecution) {
        return;
      }
    }

    abortSignal?.throwIfAborted();
    const postState = this.taskScheduleService.buildPostExecutionState(task, scheduledFor);
    task.status = postState.status;
    task.lastTriggeredAt = postState.lastTriggeredAt;
    task.updatedAt = postState.updatedAt;
    if (postState.nextTriggerAt) {
      task.nextTriggerAt = postState.nextTriggerAt;
    }
    const advancedTask = await this.updateTaskIfCurrent(task);
    if (!advancedTask) {
      return;
    }
    task = advancedTask;
    await this.scheduledTaskWakeupService.scheduleTask(task);

    this.loggerService.warn("[ScheduledTaskProcessor] Skipped scheduled run occurrence because a previous run is still active", {
      taskId: task.id,
      scheduledFor: scheduledFor.toISOString(),
    });
  }

  private async reconcileSettledExecution(task: TaskDefinition, execution: TaskExecution, abortSignal?: AbortSignal): Promise<boolean> {
    abortSignal?.throwIfAborted();
    if (!task.schedule.recurrenceRule) {
      return false;
    }

    const postState = this.taskScheduleService.buildPostExecutionState(task, execution.scheduledFor);
    const previousNextTriggerAt = task.nextTriggerAt;

    task.status = postState.status;
    task.lastTriggeredAt = postState.lastTriggeredAt;
    task.updatedAt = postState.updatedAt;
    task.lastErrorMessage = undefined;

    if (postState.nextTriggerAt) {
      task.nextTriggerAt = postState.nextTriggerAt;
    }

    const advancedTask = await this.updateTaskIfCurrent(task);
    if (!advancedTask) {
      return false;
    }
    task = advancedTask;

    const shouldContinue = task.status === "active" && task.nextTriggerAt.getTime() <= Date.now();
    if (!shouldContinue) {
      await this.scheduledTaskWakeupService.scheduleTask(task);
    }

    this.loggerService.warn("[ScheduledTaskProcessor] Advanced recurring task past an already-settled occurrence", {
      taskId: task.id,
      executionId: execution.id,
      executionStatus: execution.status,
      previousNextTriggerAt: previousNextTriggerAt.toISOString(),
      nextTriggerAt: postState.nextTriggerAt?.toISOString() ?? null,
      continuedInline: shouldContinue,
    });

    return shouldContinue;
  }

  private ensureMessagePayload(task: TaskDefinition): TaskMessagePayload {
    if (task.executionMode !== "message" || task.payload.kind !== "message") {
      throw new Error("Scheduled message execution requested for non-message task payload");
    }

    if (!task.payload.content || task.payload.content.length === 0) {
      throw new Error("Scheduled message task payload must include content");
    }

    return task.payload;
  }

  private async updateTaskIfCurrent(task: TaskDefinition): Promise<TaskDefinition | null> {
    try {
      return await this.taskDefinitionRepository.update(task);
    } catch (error) {
      if (error instanceof Error && error.message === "scheduled_task_definition_authority_conflict") {
        return null;
      }
      throw error;
    }
  }

  private async updateExecutionIfCurrent(execution: TaskExecution): Promise<TaskExecution | null> {
    try {
      return await this.taskExecutionRepository.update(execution);
    } catch (error) {
      if (error instanceof Error && error.message === "scheduled_task_execution_authority_conflict") {
        return null;
      }
      throw error;
    }
  }

  private async saveScheduledAssistantMessage(
    execution: TaskExecution,
    conversationId: string,
    content: Message["content"],
    timestamp: Date,
  ): Promise<Message> {
    const messageId = uuidv5(execution.id, ScheduledTaskProcessor.MESSAGE_ID_NAMESPACE);
    const existingMessage = await this.messageRepository.getMessage(messageId);
    if (existingMessage) {
      await this.conversationActivityService.recordMessageActivity(existingMessage, 'scheduled_task_message');
      return existingMessage;
    }

    const message: Message = {
      id: messageId,
      role: "assistant",
      content,
      timestamp,
      conversationId,
    };

    try {
      await this.messageRepository.save(message);
      await this.conversationActivityService.recordMessageActivity(message, 'scheduled_task_message');
      return message;
    } catch (error: any) {
      if (!this.isUniqueConstraintError(error)) {
        throw error;
      }

      const persisted = await this.messageRepository.getMessage(messageId);
      if (!persisted) {
        throw error;
      }

      await this.conversationActivityService.recordMessageActivity(persisted, 'scheduled_task_message');

      return persisted;
    }
  }

  private isUniqueConstraintError(error: any): boolean {
    const code = error?.cause?.code || error?.code;
    return code === "23505" || code === "SQLITE_CONSTRAINT";
  }

  private async createScheduledTaskNotification(
    userId: string,
    input: Omit<Parameters<NotificationAppService["createNotification"]>[0], "userId">,
    context: string,
  ): Promise<void> {
    this.loggerService.info("[ScheduledTaskProcessor] Creating scheduled task notification", {
      context,
      userId,
      type: input.type,
      sourceId: input.sourceId ?? null,
    });

    try {
      const notification = await this.notificationAppService.createNotification({
        userId,
        ...input,
      });

      this.loggerService.info("[ScheduledTaskProcessor] Created scheduled task notification", {
        context,
        notificationId: notification.id,
        userId,
        type: notification.type,
        sourceId: notification.sourceId ?? null,
      });
    } catch (error) {
      this.loggerService.warn("[ScheduledTaskProcessor] Failed to create scheduled task notification", {
        context,
        userId,
        type: input.type,
        sourceId: input.sourceId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
