import { inject, injectable } from "inversify";
import type { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import type { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { TaskExecutionRepository } from "../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ScheduledTaskRunLifecycleService } from "../../../domain/ports/services/scheduling/ScheduledTaskRunLifecycleService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ScheduledTaskDeliveryRouter } from "./ScheduledTaskDeliveryRouter.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { NotificationAppService } from "../../../../shared/application/services/notifications/NotificationAppService.js";

@injectable()
export class ScheduledTaskRunLifecycleServiceImpl implements ScheduledTaskRunLifecycleService {
  constructor(
    @inject(CoreTypes.RunRepository) private readonly runRepository: RunRepository,
    @inject(CoreTypes.MessageRepository) private readonly messageRepository: MessageRepository,
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.TaskExecutionRepository)
    private readonly taskExecutionRepository: TaskExecutionRepository,
    @inject(CoreTypes.ScheduledTaskDeliveryRouter)
    private readonly deliveryRouter: ScheduledTaskDeliveryRouter,
    @inject(SharedTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {}

  async handleRunCompleted(runId: string, resultMessageId: string): Promise<void> {
    const run = await this.runRepository.getById(runId);
    if (!run || run.origin !== "schedule" || !run.taskDefinitionId || !run.taskExecutionId) {
      return;
    }

    const [task, execution, message] = await Promise.all([
      this.taskDefinitionRepository.getById(run.taskDefinitionId),
      this.taskExecutionRepository.getById(run.taskExecutionId),
      this.messageRepository.getMessage(resultMessageId),
    ]);

    if (!task || !execution || !message) {
      this.loggerService.warn("[ScheduledTaskRunLifecycleService] Unable to finalize scheduled run completion because related entities are missing", {
        runId,
        taskDefinitionId: run.taskDefinitionId,
        taskExecutionId: run.taskExecutionId,
        resultMessageId,
      });
      return;
    }

    await this.deliveryRouter.deliver({
      executionId: execution.id,
      taskDefinitionId: task.id,
      userId: task.userId,
      conversationId: run.conversationId,
      message,
      channels: task.deliveryChannels,
    });

    execution.status = "completed";
    execution.messageId = resultMessageId;
    execution.completedAt = new Date();
    execution.errorMessage = undefined;
    execution.updatedAt = new Date();
    const completedExecution = await this.updateExecutionIfCurrent(execution);
    if (!completedExecution) {
      return;
    }
    execution.version = completedExecution.version;

    if (task.status === "cancelled" || task.status === "paused") {
      return;
    }

    if (task.status === "failed") {
      task.status = task.schedule.recurrenceRule ? "active" : "completed";
    }
    task.lastErrorMessage = undefined;
    task.updatedAt = new Date();
    const completedTask = await this.updateTaskIfCurrent(task);
    if (!completedTask) {
      return;
    }
    task.version = completedTask.version;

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
        runId,
        conversationId: run.conversationId,
        status: execution.status,
      },
      action: run.conversationId
        ? {
            type: "open_conversation",
            targetId: run.conversationId,
            label: "Open conversation",
          }
        : undefined,
    });

    this.loggerService.info("[ScheduledTaskRunLifecycleService] Finalized scheduled run completion", {
      runId,
      taskId: task.id,
      executionId: execution.id,
      resultMessageId,
    });
  }

  async handleRunFailed(runId: string, errorMessage: string): Promise<void> {
    await this.handleTerminalFailure(runId, "failed", errorMessage);
  }

  async handleRunCancelled(runId: string, reason?: string): Promise<void> {
    await this.handleTerminalFailure(runId, "cancelled", reason || "Run cancelled");
  }

  private async handleTerminalFailure(
    runId: string,
    status: "failed" | "cancelled",
    errorMessage: string,
  ): Promise<void> {
    const run = await this.runRepository.getById(runId);
    if (!run || run.origin !== "schedule" || !run.taskDefinitionId || !run.taskExecutionId) {
      return;
    }

    const [task, execution] = await Promise.all([
      this.taskDefinitionRepository.getById(run.taskDefinitionId),
      this.taskExecutionRepository.getById(run.taskExecutionId),
    ]);

    if (!task || !execution) {
      return;
    }

    execution.status = status;
    execution.errorMessage = errorMessage;
    execution.completedAt = new Date();
    execution.updatedAt = new Date();
    const terminalExecution = await this.updateExecutionIfCurrent(execution);
    if (!terminalExecution) {
      return;
    }
    execution.version = terminalExecution.version;

    task.status = this.resolveTerminalTaskStatus(task, status);
    task.lastErrorMessage = errorMessage;
    task.updatedAt = new Date();
    const terminalTask = await this.updateTaskIfCurrent(task);
    if (!terminalTask) {
      return;
    }
    task.version = terminalTask.version;

    await this.createScheduledTaskNotification(
      task.userId,
      this.buildTerminalFailureNotification(task, execution, run, status, errorMessage),
    );

    this.loggerService.warn("[ScheduledTaskRunLifecycleService] Finalized scheduled run terminal failure", {
      runId,
      taskId: task.id,
      executionId: execution.id,
      status,
      errorMessage,
    });
  }

  private async createScheduledTaskNotification(
    userId: string,
    input: Omit<Parameters<NotificationAppService["createNotification"]>[0], "userId">,
  ): Promise<void> {
    this.loggerService.info("[ScheduledTaskRunLifecycleService] Creating scheduled task notification", {
      userId,
      type: input.type,
      sourceId: input.sourceId ?? null,
    });

    try {
      const notification = await this.notificationAppService.createNotification({
        userId,
        ...input,
      });

      this.loggerService.info("[ScheduledTaskRunLifecycleService] Created scheduled task notification", {
        notificationId: notification.id,
        userId,
        type: notification.type,
        sourceId: notification.sourceId ?? null,
      });
    } catch (error) {
      this.loggerService.warn("[ScheduledTaskRunLifecycleService] Failed to create scheduled task notification", {
        userId,
        type: input.type,
        sourceId: input.sourceId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private resolveTerminalTaskStatus(
    task: TaskDefinition,
    status: "failed" | "cancelled",
  ): TaskDefinition["status"] {
    if (task.status === "cancelled" || task.status === "paused") return task.status;
    if (task.schedule.recurrenceRule) return "active";
    return status;
  }

  private buildTerminalFailureNotification(
    task: TaskDefinition,
    execution: TaskExecution,
    run: NonNullable<Awaited<ReturnType<RunRepository["getById"]>>>,
    status: "failed" | "cancelled",
    errorMessage: string,
  ): Omit<Parameters<NotificationAppService["createNotification"]>[0], "userId"> {
    const cancelled = status === "cancelled";
    return {
      type: cancelled ? "scheduled_task.cancelled" : "scheduled_task.failed",
      title: cancelled ? "Scheduled task cancelled" : "Scheduled task failed",
      preview: cancelled
        ? `Scheduled task ${task.id} was cancelled.`
        : `Scheduled task ${task.id} failed: ${errorMessage}`,
      priority: cancelled ? "normal" : "high",
      sourceType: "scheduled_task",
      sourceId: task.id,
      metadata: {
        taskId: task.id,
        executionId: execution.id,
        runId: run.id,
        conversationId: run.conversationId,
        status,
        errorMessage,
      },
      action: run.conversationId
        ? { type: "open_conversation", targetId: run.conversationId, label: "Open conversation" }
        : undefined,
    };
  }

  private async updateTaskIfCurrent(task: Awaited<ReturnType<TaskDefinitionRepository["getById"]>>): Promise<NonNullable<typeof task> | null> {
    if (!task) return null;
    try {
      return await this.taskDefinitionRepository.update(task);
    } catch (error) {
      if (error instanceof Error && error.message === "scheduled_task_definition_authority_conflict") return null;
      throw error;
    }
  }

  private async updateExecutionIfCurrent(execution: Awaited<ReturnType<TaskExecutionRepository["getById"]>>): Promise<NonNullable<typeof execution> | null> {
    if (!execution) return null;
    try {
      return await this.taskExecutionRepository.update(execution);
    } catch (error) {
      if (error instanceof Error && error.message === "scheduled_task_execution_authority_conflict") return null;
      throw error;
    }
  }
}
