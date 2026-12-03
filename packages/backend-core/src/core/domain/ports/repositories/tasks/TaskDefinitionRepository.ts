import { TaskDefinition } from "../../../models/tasks/TaskDefinition.js";

export interface TaskDefinitionRepository {
  save(task: TaskDefinition): Promise<TaskDefinition>;
  update(task: TaskDefinition): Promise<TaskDefinition>;
  getById(taskId: string): Promise<TaskDefinition | null>;
  listByUser(userId: string): Promise<TaskDefinition[]>;
  listActiveTasks(limit: number, offset: number): Promise<TaskDefinition[]>;
  listDueTasks(now: Date, limit: number): Promise<TaskDefinition[]>;
  pause(taskId: string, updatedAt: Date): Promise<void>;
  resume(taskId: string, nextTriggerAt: Date, updatedAt: Date): Promise<void>;
  cancel(taskId: string, updatedAt: Date): Promise<void>;
  delete(taskId: string): Promise<void>;
  completeOneShot(taskId: string, lastTriggeredAt: Date, updatedAt: Date): Promise<void>;
}
