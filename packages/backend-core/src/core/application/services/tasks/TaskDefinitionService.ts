import type { RunExecutionSettings } from '../../../domain/models/runs/RunExecutionSettings.js';
import { LLMSettings } from "../../../domain/models/llms/LLMSettings.js";
import { ContentItem } from "../../../domain/models/messages/Message.js";
import {
  DeliveryChannel,
  TaskConversationRoutingPolicy,
  TaskDefinition,
  TaskExecutionMode,
} from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";

export type TaskRelativeTimeUnit = "minutes" | "hours" | "days" | "weeks" | "months";

export interface TaskRelativeTimeInput {
  amount: number;
  unit: TaskRelativeTimeUnit;
}

export interface TaskScheduleInput {
  dueAt?: Date | string;
  localDateTime?: string;
  relative?: TaskRelativeTimeInput;
  recurrenceRule?: string;
  timezone?: string;
}

export interface CreateTaskMessagePayloadInput {
  kind: "message";
  content: ContentItem[];
  subject?: string;
  previewText?: string;
}

export interface CreateTaskRunPayloadInput {
  kind: "run";
  content: ContentItem[];
  instructions?: string;
  model?: string;
  settings?: LLMSettings;
  providerStreamingEnabled?: boolean | null;
  execution?: RunExecutionSettings;
}

export type CreateTaskPayloadInput =
  | CreateTaskMessagePayloadInput
  | CreateTaskRunPayloadInput;

export interface TaskDefinitionRequestContext {
  /** Server-reserved resource ID for a retryable memory action. */
  reservedId?: string;
  conversationId?: string;
}

export interface CreateTaskDefinitionInput {
  executionMode: TaskExecutionMode;
  conversationRoutingPolicy?: TaskConversationRoutingPolicy;
  deliveryChannels: DeliveryChannel[];
  schedule: TaskScheduleInput;
  payload: CreateTaskPayloadInput;
}

export interface UpdateTaskDefinitionInput {
  conversationRoutingPolicy?: TaskConversationRoutingPolicy;
  deliveryChannels?: DeliveryChannel[];
  schedule?: TaskScheduleInput;
  payload?: CreateTaskPayloadInput;
}

export interface TaskDefinitionService {
  createTask(
    userId: string,
    input: CreateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): Promise<TaskDefinition>;
  recoverReservedTask?(taskId:string,userId:string):Promise<TaskDefinition | null>;
  getTask(taskId: string, userId: string): Promise<TaskDefinition | null>;
  listTasks(userId: string): Promise<TaskDefinition[]>;
  updateTask(
    taskId: string,
    userId: string,
    input: UpdateTaskDefinitionInput,
    context?: TaskDefinitionRequestContext,
  ): Promise<TaskDefinition>;
  pauseTask(taskId: string, userId: string): Promise<void>;
  resumeTask(taskId: string, userId: string): Promise<TaskDefinition>;
  cancelTask(taskId: string, userId: string): Promise<void>;
  deleteTask(taskId: string, userId: string): Promise<void>;
  listExecutions(taskId: string, userId: string): Promise<TaskExecution[]>;
  getExecution(taskId: string, executionId: string, userId: string): Promise<TaskExecution | null>;
}
