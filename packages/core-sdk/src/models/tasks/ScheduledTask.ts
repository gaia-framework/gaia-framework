import type { RunExecutionSettings } from '../../clients/RunsClient';
import type { LLMSettings } from '../llms/LLMSettings';

export type TaskStatus = 'active' | 'paused' | 'completed' | 'cancelled' | 'failed';
export type TaskDeliveryChannel = 'conversation' | 'websocket' | 'email';
export type TaskRoutingPolicy = 'reply_to_origin' | 'dedicated_conversation';

export interface TaskScheduleInput {
  dueAt?: string;
  localDateTime?: string;
  relative?: { amount: number; unit: 'minutes' | 'hours' | 'days' | 'weeks' | 'months' };
  recurrenceRule?: string;
  timezone?: string;
}

export type TaskPayload =
  | {
      kind: 'message';
      content: Array<{ type: 'text'; text: string }>;
      subject?: string;
      previewText?: string;
    }
  | {
      kind: 'run';
      content: Array<{ type: 'text'; text: string }>;
      instructions?: string;
      model?: string;
      settings?: LLMSettings;
      providerStreamingEnabled?: boolean | null;
      execution?: RunExecutionSettings;
    };

export interface CreateTaskParams {
  conversationId?: string;
  executionMode: 'message' | 'run';
  conversationRoutingPolicy?: TaskRoutingPolicy;
  deliveryChannels: TaskDeliveryChannel[];
  schedule: TaskScheduleInput;
  payload: TaskPayload;
}

export type UpdateTaskParams = Partial<Omit<CreateTaskParams, 'executionMode'>>;

/** Dates are ISO strings on the HTTP interface. */
export interface ScheduledTask {
  id: string;
  userId: string;
  triggerType: 'schedule';
  executionMode: 'message' | 'run';
  status: TaskStatus;
  originConversationId?: string | null;
  targetConversationId?: string | null;
  conversationRoutingPolicy: TaskRoutingPolicy;
  deliveryChannels: TaskDeliveryChannel[];
  schedule: { dueAt?: string; recurrenceRule?: string; timezone: string };
  payload: TaskPayload;
  nextTriggerAt: string;
  lastTriggeredAt?: string;
  lastRunId?: string | null;
  lastErrorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskExecution {
  id: string;
  taskDefinitionId: string;
  userId: string;
  executionMode: 'message' | 'run';
  status: 'running' | 'awaiting_run' | 'completed' | 'failed' | 'cancelled' | 'skipped';
  scheduledFor: string;
  startedAt: string;
  completedAt?: string;
  runId?: string | null;
  messageId?: string | null;
  errorMessage?: string | null;
  skipReason?: string | null;
  createdAt: string;
  updatedAt: string;
  deliveryChannels: TaskDeliveryChannel[];
}
