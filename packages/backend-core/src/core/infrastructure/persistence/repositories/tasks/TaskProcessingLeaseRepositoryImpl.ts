import { inject, injectable } from "inversify";
import { TaskProcessingLeaseRepository } from "../../../../domain/ports/repositories/tasks/TaskProcessingLeaseRepository.js";
import CoreTypes from "../../../di/types.js";
import { TaskProcessingLeaseDao } from "../../dao/TaskProcessingLeaseDao.js";

@injectable()
export class TaskProcessingLeaseRepositoryImpl implements TaskProcessingLeaseRepository {
  constructor(
    @inject(CoreTypes.TaskProcessingLeaseDao) private readonly taskProcessingLeaseDao: TaskProcessingLeaseDao,
  ) {}

  tryAcquire(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean> {
    return this.taskProcessingLeaseDao.tryAcquire(taskDefinitionId, ownerId, now, expiresAt);
  }

  renew(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean> {
    return this.taskProcessingLeaseDao.renew(taskDefinitionId, ownerId, now, expiresAt);
  }

  release(taskDefinitionId: string, ownerId: string): Promise<void> {
    return this.taskProcessingLeaseDao.release(taskDefinitionId, ownerId);
  }

  deleteExpiredLeasesOlderThan(cutoff: Date, limit: number): Promise<number> {
    return this.taskProcessingLeaseDao.deleteExpiredLeasesOlderThan(cutoff, limit);
  }
}
