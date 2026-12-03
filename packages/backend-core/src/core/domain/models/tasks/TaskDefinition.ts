import type { RunExecutionSettings } from '../runs/RunExecutionSettings.js';
import { LLMSettings } from "../llms/LLMSettings.js";
import { ContentItem } from "../messages/Message.js";

export type TaskTriggerType = "schedule";
export type TaskExecutionMode = "message" | "run";
export type TaskStatus = "active" | "paused" | "completed" | "cancelled" | "failed";
export type TaskConversationRoutingPolicy = "reply_to_origin" | "dedicated_conversation";
export type DeliveryChannel = "conversation" | "websocket" | "email";

export interface TaskSchedule {
  dueAt?: Date;
  recurrenceRule?: string;
  timezone: string;
}

export interface TaskMessagePayload {
  kind: "message";
  content: ContentItem[];
  subject?: string;
  previewText?: string;
}

export interface TaskRunPayload {
  kind: "run";
  content: ContentItem[];
  instructions?: string;
  model?: string;
  settings?: LLMSettings;
  providerStreamingEnabled?: boolean | null;
  execution?: RunExecutionSettings;
}

export type TaskPayload = TaskMessagePayload | TaskRunPayload;

export interface TaskDefinition {
  id: string;
  userId: string;
  triggerType: TaskTriggerType;
  executionMode: TaskExecutionMode;
  status: TaskStatus;
  originConversationId?: string;
  targetConversationId?: string;
  conversationRoutingPolicy: TaskConversationRoutingPolicy;
  deliveryChannels: DeliveryChannel[];
  schedule: TaskSchedule;
  payload: TaskPayload;
  nextTriggerAt: Date;
  lastTriggeredAt?: Date;
  lastRunId?: string;
  createdAt: Date;
  updatedAt: Date;
  lastErrorMessage?: string;
  version?: number;
}
