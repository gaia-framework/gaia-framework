import { DeliveryChannel } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskDeliveryAttempt } from "../../../domain/models/tasks/TaskDeliveryAttempt.js";

export interface TaskDeliveryAttemptDao {
  create(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt>;
  claim(attempt: TaskDeliveryAttempt, leaseToken: string, now: Date, leaseExpiresAt: Date): Promise<TaskDeliveryAttempt | null>;
  beginDelivery(id: string, leaseToken: string, now: Date): Promise<boolean>;
  complete(id: string, leaseToken: string, status: TaskDeliveryAttempt["status"], completedAt: Date, errorMessage?: string, lastErrorCode?: string, nextAttemptAt?: Date | null): Promise<boolean>;
  getByExecutionAndChannel(taskExecutionId: string, channel: DeliveryChannel): Promise<TaskDeliveryAttempt | null>;
  update(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt>;
  listByExecution(taskExecutionId: string): Promise<TaskDeliveryAttempt[]>;
  deleteTerminalAttemptsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
