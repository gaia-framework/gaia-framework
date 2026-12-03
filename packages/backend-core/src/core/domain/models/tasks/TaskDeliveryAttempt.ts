import { DeliveryChannel } from "./TaskDefinition.js";

export type TaskDeliveryAttemptStatus = "pending" | "claimed" | "sending" | "sent" | "failed" | "skipped" | "outcome_unknown";

export interface TaskDeliveryAttempt {
  id: string;
  taskExecutionId: string;
  channel: DeliveryChannel;
  status: TaskDeliveryAttemptStatus;
  attemptedAt: Date;
  completedAt?: Date;
  errorMessage?: string;
  leaseToken?: string | null;
  leaseExpiresAt?: Date | null;
  attemptCount?: number;
  nextAttemptAt?: Date | null;
  lastErrorCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}
