import { inject, injectable } from "inversify";
import { DeliveryChannel } from "../../../../domain/models/tasks/TaskDefinition.js";
import { TaskDeliveryAttempt } from "../../../../domain/models/tasks/TaskDeliveryAttempt.js";
import { TaskDeliveryAttemptRepository } from "../../../../domain/ports/repositories/tasks/TaskDeliveryAttemptRepository.js";
import CoreTypes from "../../../di/types.js";
import { TaskDeliveryAttemptDao } from "../../dao/TaskDeliveryAttemptDao.js";

@injectable()
export class TaskDeliveryAttemptRepositoryImpl implements TaskDeliveryAttemptRepository {
  constructor(
    @inject(CoreTypes.TaskDeliveryAttemptDao) private readonly taskDeliveryAttemptDao: TaskDeliveryAttemptDao,
  ) {}

  create(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt> { return this.taskDeliveryAttemptDao.create(attempt); }
  claim(attempt: TaskDeliveryAttempt, leaseToken: string, now: Date, leaseExpiresAt: Date): Promise<TaskDeliveryAttempt | null> { return this.taskDeliveryAttemptDao.claim(attempt, leaseToken, now, leaseExpiresAt); }
  beginDelivery(id: string, leaseToken: string, now: Date): Promise<boolean> { return this.taskDeliveryAttemptDao.beginDelivery(id, leaseToken, now); }
  complete(id: string, leaseToken: string, status: TaskDeliveryAttempt["status"], completedAt: Date, errorMessage?: string, lastErrorCode?: string, nextAttemptAt?: Date | null): Promise<boolean> { return this.taskDeliveryAttemptDao.complete(id, leaseToken, status, completedAt, errorMessage, lastErrorCode, nextAttemptAt); }
  getByExecutionAndChannel(taskExecutionId: string, channel: DeliveryChannel): Promise<TaskDeliveryAttempt | null> { return this.taskDeliveryAttemptDao.getByExecutionAndChannel(taskExecutionId, channel); }
  update(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt> { return this.taskDeliveryAttemptDao.update(attempt); }
  listByExecution(taskExecutionId: string): Promise<TaskDeliveryAttempt[]> { return this.taskDeliveryAttemptDao.listByExecution(taskExecutionId); }
  deleteTerminalAttemptsOlderThan(cutoff: Date, limit: number): Promise<number> { return this.taskDeliveryAttemptDao.deleteTerminalAttemptsOlderThan(cutoff, limit); }
}
