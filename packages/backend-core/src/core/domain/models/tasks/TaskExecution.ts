import { DeliveryChannel, TaskExecutionMode } from "./TaskDefinition.js";

export type TaskExecutionStatus =
  | "running"
  | "awaiting_run"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface TaskExecution {
  id: string;
  taskDefinitionId: string;
  userId: string;
  executionMode: TaskExecutionMode;
  status: TaskExecutionStatus;
  scheduledFor: Date;
  startedAt: Date;
  completedAt?: Date;
  runId?: string;
  messageId?: string;
  errorMessage?: string;
  skipReason?: string;
  createdAt: Date;
  updatedAt: Date;
  deliveryChannels: DeliveryChannel[];
  version?: number;
}
