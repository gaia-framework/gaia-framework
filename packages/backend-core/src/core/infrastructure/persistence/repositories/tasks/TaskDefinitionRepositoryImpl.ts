import { inject, injectable } from "inversify";
import { TaskDefinition } from "../../../../domain/models/tasks/TaskDefinition.js";
import { TaskDefinitionRepository } from "../../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import CoreTypes from "../../../di/types.js";
import { TaskDefinitionDao } from "../../dao/TaskDefinitionDao.js";

@injectable()
export class TaskDefinitionRepositoryImpl implements TaskDefinitionRepository {
  constructor(
    @inject(CoreTypes.TaskDefinitionDao) private readonly taskDefinitionDao: TaskDefinitionDao,
  ) {}

  save(task: TaskDefinition): Promise<TaskDefinition> { return this.taskDefinitionDao.save(task); }
  update(task: TaskDefinition): Promise<TaskDefinition> { return this.taskDefinitionDao.update(task); }
  getById(taskId: string): Promise<TaskDefinition | null> { return this.taskDefinitionDao.getById(taskId); }
  listByUser(userId: string): Promise<TaskDefinition[]> { return this.taskDefinitionDao.listByUser(userId); }
  listActiveTasks(limit: number, offset: number): Promise<TaskDefinition[]> { return this.taskDefinitionDao.listActiveTasks(limit, offset); }
  listDueTasks(now: Date, limit: number): Promise<TaskDefinition[]> { return this.taskDefinitionDao.listDueTasks(now, limit); }
  pause(taskId: string, updatedAt: Date): Promise<void> { return this.taskDefinitionDao.pause(taskId, updatedAt); }
  resume(taskId: string, nextTriggerAt: Date, updatedAt: Date): Promise<void> { return this.taskDefinitionDao.resume(taskId, nextTriggerAt, updatedAt); }
  cancel(taskId: string, updatedAt: Date): Promise<void> { return this.taskDefinitionDao.cancel(taskId, updatedAt); }
  delete(taskId: string): Promise<void> { return this.taskDefinitionDao.delete(taskId); }
  completeOneShot(taskId: string, lastTriggeredAt: Date, updatedAt: Date): Promise<void> { return this.taskDefinitionDao.completeOneShot(taskId, lastTriggeredAt, updatedAt); }
}
