import { inject, injectable } from "inversify";
import moment from "moment-timezone";
import { v4 as uuidv4 } from "uuid";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { TaskExecutionRepository } from "../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import {
  CreateTaskDefinitionInput,
  TaskDefinitionService,
  TaskDefinitionRequestContext,
  UpdateTaskDefinitionInput,
} from "./TaskDefinitionService.js";
import type { ContentItem } from "../../../domain/models/messages/Message.js";
import { TaskDefinition, TaskSchedule } from "../../../domain/models/tasks/TaskDefinition.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ConversationAppService } from "../conversations/ConversationAppService.js";
import { ScheduledTaskWakeupService } from "./ScheduledTaskWakeupService.js";

interface ResolvedTaskDefinitionInput extends CreateTaskDefinitionInput {
  originConversationId?: string;
  targetConversationId?: string;
  conversationRoutingPolicy: TaskDefinition["conversationRoutingPolicy"];
}

type ScheduledTaskTextContentItem = Extract<ContentItem, { type: "text" }>;

const normalizeTaskPayloadContent = (content: unknown): ContentItem[] => {
  if (!Array.isArray(content)) {
    return [];
  }

  return content.map((item) => {
    if (!item || typeof item !== "object") {
      throw new Error("Scheduled task content items must be plain text");
    }

    const contentItem = item as { type?: string; text?: string; url?: string; bucket?: string; key?: string };

    if ((contentItem.type === undefined || contentItem.type === "text") && typeof contentItem.text === "string") {
      return {
        type: "text",
        text: contentItem.text,
      } as ScheduledTaskTextContentItem;
    }

    throw new Error("Scheduled task content items must be plain text");
  });
};

const normalizeTaskPayload = (payload: CreateTaskDefinitionInput["payload"]): CreateTaskDefinitionInput["payload"] => {
  if (payload.kind === "message") {
    return {
      ...payload,
      content: normalizeTaskPayloadContent(payload.content),
    };
  }

  return {
    ...payload,
    content: normalizeTaskPayloadContent(payload.content),
  };
};

@injectable()
export class TaskDefinitionServiceImpl implements TaskDefinitionService {
  constructor(
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.TaskExecutionRepository)
    private readonly taskExecutionRepository: TaskExecutionRepository,
    @inject(CoreTypes.TaskScheduleService)
    private readonly taskScheduleService: TaskScheduleService,
    @inject(CoreTypes.ConversationAppService)
    private readonly conversationAppService: ConversationAppService,
    @inject(CoreTypes.ScheduledTaskWakeupService)
    private readonly scheduledTaskWakeupService: ScheduledTaskWakeupService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) { }

  async createTask(
    userId: string,
    input: CreateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): Promise<TaskDefinition> {
    const now = new Date();
    const normalizedInput = this.resolveCreateInput(input, context);
    const normalizedSchedule = this.normalizeSchedule(normalizedInput.schedule, now);
    await this.validateNormalizedInput(userId, normalizedInput, normalizedSchedule);

    const task: TaskDefinition = {
      id: context?.reservedId ?? uuidv4(),
      userId,
      triggerType: "schedule",
      executionMode: normalizedInput.executionMode,
      status: "active",
      originConversationId: normalizedInput.originConversationId,
      targetConversationId: normalizedInput.targetConversationId,
      conversationRoutingPolicy: normalizedInput.conversationRoutingPolicy,
      deliveryChannels: [...new Set(normalizedInput.deliveryChannels)],
      schedule: {
        dueAt: normalizedSchedule.dueAt,
        recurrenceRule: normalizedSchedule.recurrenceRule,
        timezone: normalizedSchedule.timezone,
      },
      payload: normalizedInput.payload,
      nextTriggerAt: this.taskScheduleService.computeInitialNextTriggerAt(normalizedSchedule, now),
      createdAt: now,
      updatedAt: now,
    };


    this.loggerService.debug("[TaskDefinitionService] Creating scheduled task with resolved input", {
      ...task,
    });

    await this.taskDefinitionRepository.save(task);
    await this.scheduledTaskWakeupService.scheduleTask(task);
    this.loggerService.info("[TaskDefinitionService] Created scheduled task", {
      taskId: task.id,
      userId,
      executionMode: task.executionMode,
      nextTriggerAt: task.nextTriggerAt.toISOString(),
    });
    return task;
  }

  async recoverReservedTask(taskId:string,userId:string) {
    const task = await this.getTask(taskId,userId);
    if (task?.status === 'active') await this.scheduledTaskWakeupService.scheduleTask(task);
    return task;
  }

  async getTask(taskId: string, userId: string): Promise<TaskDefinition | null> {
    const task = await this.taskDefinitionRepository.getById(taskId);
    return task && task.userId === userId ? task : null;
  }

  async listTasks(userId: string): Promise<TaskDefinition[]> {
    return this.taskDefinitionRepository.listByUser(userId);
  }

  async updateTask(
    taskId: string,
    userId: string,
    input: UpdateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): Promise<TaskDefinition> {
    const task = await this.requireOwnedTask(taskId, userId);
    const candidate = this.resolveUpdateInput(task, input, context);
    const now = new Date();
    const normalizedSchedule = this.normalizeSchedule(candidate.schedule, now);

    await this.validateNormalizedInput(userId, candidate, normalizedSchedule);

    task.originConversationId = candidate.originConversationId;
    task.targetConversationId = candidate.targetConversationId;
    task.conversationRoutingPolicy = candidate.conversationRoutingPolicy;
    task.deliveryChannels = [...new Set(candidate.deliveryChannels)];
    task.schedule = {
      dueAt: normalizedSchedule.dueAt,
      recurrenceRule: normalizedSchedule.recurrenceRule,
      timezone: normalizedSchedule.timezone,
    };
    task.payload = candidate.payload;
    task.updatedAt = new Date();

    if (task.status !== "cancelled" && task.status !== "completed") {
      task.nextTriggerAt = this.taskScheduleService.computeInitialNextTriggerAt(task.schedule, now);
    }

    const updatedTask = await this.taskDefinitionRepository.update(task);
    await this.scheduledTaskWakeupService.scheduleTask(updatedTask);
    return updatedTask;
  }

  async pauseTask(taskId: string, userId: string): Promise<void> {
    await this.requireOwnedTask(taskId, userId);
    await this.taskDefinitionRepository.pause(taskId, new Date());
    await this.scheduledTaskWakeupService.unscheduleTask(taskId);
  }

  async resumeTask(taskId: string, userId: string): Promise<TaskDefinition> {
    const task = await this.requireOwnedTask(taskId, userId);
    const updatedTask: TaskDefinition = {
      ...task,
      status: "active",
      nextTriggerAt: this.taskScheduleService.computeInitialNextTriggerAt(task.schedule, new Date()),
      updatedAt: new Date(),
    };
    await this.taskDefinitionRepository.resume(taskId, updatedTask.nextTriggerAt, updatedTask.updatedAt);
    await this.scheduledTaskWakeupService.scheduleTask(updatedTask);
    return updatedTask;
  }

  async cancelTask(taskId: string, userId: string): Promise<void> {
    await this.requireOwnedTask(taskId, userId);
    const cancelledAt = new Date();
    await this.taskDefinitionRepository.cancel(taskId, cancelledAt);
    const runningExecution = await this.taskExecutionRepository.getRunningByTask(taskId);
    if (runningExecution) {
      runningExecution.status = "cancelled";
      runningExecution.completedAt = cancelledAt;
      runningExecution.errorMessage = "Scheduled task cancelled";
      runningExecution.updatedAt = cancelledAt;
      try {
        await this.taskExecutionRepository.update(runningExecution);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "scheduled_task_execution_authority_conflict") {
          throw error;
        }
      }
    }
    await this.scheduledTaskWakeupService.unscheduleTask(taskId);
  }

  async deleteTask(taskId: string, userId: string): Promise<void> {
    await this.requireOwnedTask(taskId, userId);
    await this.taskDefinitionRepository.delete(taskId);
    await this.scheduledTaskWakeupService.unscheduleTask(taskId);
  }

  async listExecutions(taskId: string, userId: string) {
    await this.requireOwnedTask(taskId, userId);
    return this.taskExecutionRepository.listByTask(taskId);
  }

  async getExecution(taskId: string, executionId: string, userId: string) {
    await this.requireOwnedTask(taskId, userId);
    const execution = await this.taskExecutionRepository.getById(executionId);
    if (!execution || execution.taskDefinitionId !== taskId) {
      return null;
    }

    return execution;
  }

  private async requireOwnedTask(taskId: string, userId: string): Promise<TaskDefinition> {
    const task = await this.taskDefinitionRepository.getById(taskId);
    if (!task || task.userId !== userId) {
      throw new Error("Scheduled task not found or not owned by the user");
    }

    return task;
  }

  private async validateNormalizedInput(
    userId: string,
    input: ResolvedTaskDefinitionInput,
    normalizedSchedule: TaskSchedule,
  ): Promise<void> {
    if (input.deliveryChannels.length === 0) {
      throw new Error("At least one delivery channel is required");
    }

    this.taskScheduleService.validateSchedule(normalizedSchedule, new Date());

    if (input.conversationRoutingPolicy === "reply_to_origin") {
      if (!input.originConversationId) {
        throw new Error("originConversationId is required when using reply_to_origin routing");
      }
    }

    if (input.originConversationId) {
      const conversation = await this.conversationAppService.getConversationById(input.originConversationId);
      if (!conversation || conversation.userId !== userId) {
        throw new Error("Origin conversation not found or not owned by the user");
      }
    }

    if (input.targetConversationId) {
      const conversation = await this.conversationAppService.getConversationById(input.targetConversationId);
      if (!conversation || conversation.userId !== userId) {
        throw new Error("Target conversation not found or not owned by the user");
      }
    }

    if (input.executionMode === "message") {
      if (input.payload.kind !== "message") {
        throw new Error("Message executionMode requires a message payload");
      }
      if (input.payload.content.length === 0) {
        throw new Error("Message payload content must not be empty");
      }
      return;
    }

    if (input.payload.kind !== "run") {
      throw new Error("Run executionMode requires a run payload");
    }
    if (input.payload.content.length === 0) {
      throw new Error("Run payload content must not be empty");
    }

    if (input.payload.model) {
      this.loggerService.debug(
        "[TaskDefinitionService] Deferring scheduled run model resolution until dispatch time",
        {
          model: input.payload.model,
        },
      );
    }
  }

  private resolveCreateInput(
    input: CreateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): ResolvedTaskDefinitionInput {
    const originConversationId = context?.conversationId;
    const conversationRoutingPolicy = this.resolveConversationRoutingPolicy(input, originConversationId);

    return {
      ...input,
      payload: normalizeTaskPayload(input.payload),
      originConversationId,
      targetConversationId: undefined,
      conversationRoutingPolicy,
    };
  }

  private resolveUpdateInput(
    task: TaskDefinition,
    input: UpdateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): ResolvedTaskDefinitionInput {
    const originConversationId = task.originConversationId ?? context?.conversationId;
    const candidate: ResolvedTaskDefinitionInput = {
      executionMode: task.executionMode,
      originConversationId,
      targetConversationId: task.targetConversationId,
      conversationRoutingPolicy: input.conversationRoutingPolicy ?? task.conversationRoutingPolicy,
      deliveryChannels: input.deliveryChannels ?? task.deliveryChannels,
      schedule: input.schedule ?? task.schedule,
      payload: normalizeTaskPayload(input.payload ?? task.payload),
    };

    if (candidate.conversationRoutingPolicy === "reply_to_origin") {
      candidate.targetConversationId = undefined;
    }

    return candidate;
  }

  private resolveConversationRoutingPolicy(
    input: CreateTaskDefinitionInput,
    originConversationId?: string,
  ): TaskDefinition["conversationRoutingPolicy"] {
    if (input.conversationRoutingPolicy) {
      return input.conversationRoutingPolicy;
    }

    if (input.executionMode === "run") {
      return "dedicated_conversation";
    }

    if (input.schedule.recurrenceRule) {
      return "dedicated_conversation";
    }

    if (originConversationId) {
      return "reply_to_origin";
    }

    return "dedicated_conversation";
  }

  private normalizeSchedule(
    schedule: CreateTaskDefinitionInput["schedule"],
    referenceNow: Date = new Date(),
  ): TaskSchedule {
    const normalizedTimezone = this.resolveTimezone(schedule);

    return {
      dueAt: this.resolveDueAt(schedule, referenceNow),
      recurrenceRule: this.normalizeOptionalString(schedule.recurrenceRule),
      timezone: normalizedTimezone,
    };
  }

  private resolveDueAt(
    schedule: CreateTaskDefinitionInput["schedule"],
    referenceNow: Date,
  ): Date | undefined {
    const normalizedRecurrenceRule = this.normalizeOptionalString(schedule.recurrenceRule);
    const normalizedLocalDateTime = this.normalizeOptionalString(schedule.localDateTime);
    const normalizedTimezone = this.resolveTimezone(schedule);
    const normalizedDueAt = this.normalizeDueAt(schedule.dueAt);
    const normalizedRelative = schedule.relative;

    const oneTimeIntentCount = [
      normalizedDueAt ? 1 : 0,
      normalizedLocalDateTime ? 1 : 0,
      normalizedRelative ? 1 : 0,
    ].reduce((sum, value) => sum + value, 0);

    if (normalizedRecurrenceRule && oneTimeIntentCount > 0) {
      throw new Error("Scheduled task must define either recurrenceRule or one one-time schedule intent, but not both");
    }

    if (!normalizedRecurrenceRule && oneTimeIntentCount !== 1) {
      throw new Error("Scheduled task must define exactly one one-time schedule intent: dueAt, localDateTime, or relative");
    }

    if (normalizedDueAt) {
      return normalizedDueAt;
    }

    if (normalizedLocalDateTime) {
      const localized = moment.tz(normalizedLocalDateTime, normalizedTimezone);
      if (!localized.isValid()) {
        throw new Error(`Invalid localDateTime value: ${normalizedLocalDateTime}`);
      }

      return localized.toDate();
    }

    if (normalizedRelative) {
      if (!Number.isFinite(normalizedRelative.amount) || normalizedRelative.amount <= 0) {
        throw new Error("relative.amount must be a positive number");
      }

      return moment(referenceNow)
        .add(normalizedRelative.amount, normalizedRelative.unit)
        .toDate();
    }

    return undefined;
  }

  private normalizeDueAt(dueAt: Date | string | undefined): Date | undefined {
    if (dueAt === undefined) {
      return undefined;
    }

    if (dueAt instanceof Date) {
      return dueAt;
    }

    if (typeof dueAt === "string") {
      return new Date(dueAt);
    }

    return new Date(dueAt as never);
  }

  private resolveTimezone(schedule: CreateTaskDefinitionInput["schedule"]): string {
    const normalizedTimezone = this.normalizeOptionalString(schedule.timezone);
    const normalizedRecurrenceRule = this.normalizeOptionalString(schedule.recurrenceRule);
    const normalizedLocalDateTime = this.normalizeOptionalString(schedule.localDateTime);

    if (normalizedLocalDateTime && !normalizedTimezone) {
      throw new Error("timezone is required when using localDateTime");
    }

    if (normalizedRecurrenceRule && !normalizedTimezone) {
      throw new Error("timezone is required when using recurrenceRule");
    }

    return normalizedTimezone ?? "UTC";
  }

  private normalizeOptionalString(value: string | undefined): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
}
