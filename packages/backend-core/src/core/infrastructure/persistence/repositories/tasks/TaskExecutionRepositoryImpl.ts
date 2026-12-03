import { inject, injectable } from "inversify";
import { TaskExecution } from "../../../../domain/models/tasks/TaskExecution.js";
import { TaskExecutionRepository } from "../../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import CoreTypes from "../../../di/types.js";
import { TaskExecutionDao } from "../../dao/TaskExecutionDao.js";

@injectable()
export class TaskExecutionRepositoryImpl implements TaskExecutionRepository {
  constructor(
    @inject(CoreTypes.TaskExecutionDao) private readonly taskExecutionDao: TaskExecutionDao,
  ) {}

  create(execution: TaskExecution): Promise<TaskExecution> { return this.taskExecutionDao.create(execution); }
  createOrGet(execution: TaskExecution): Promise<TaskExecution> { return this.taskExecutionDao.createOrGet(execution); }
  getById(executionId: string): Promise<TaskExecution | null> { return this.taskExecutionDao.getById(executionId); }
  getByTaskAndScheduledFor(taskDefinitionId: string, scheduledFor: Date): Promise<TaskExecution | null> { return this.taskExecutionDao.getByTaskAndScheduledFor(taskDefinitionId, scheduledFor); }
  getRunningByTask(taskDefinitionId: string): Promise<TaskExecution | null> { return this.taskExecutionDao.getRunningByTask(taskDefinitionId); }
  update(execution: TaskExecution): Promise<TaskExecution> { return this.taskExecutionDao.update(execution); }
  listByTask(taskDefinitionId: string): Promise<TaskExecution[]> { return this.taskExecutionDao.listByTask(taskDefinitionId); }
  deleteTerminalExecutionsOlderThan(cutoff: Date, limit: number): Promise<number> { return this.taskExecutionDao.deleteTerminalExecutionsOlderThan(cutoff, limit); }
}
