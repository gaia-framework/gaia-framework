import { TaskExecution } from "../../../models/tasks/TaskExecution.js";

export interface TaskExecutionRepository {
  create(execution: TaskExecution): Promise<TaskExecution>;
  createOrGet(execution: TaskExecution): Promise<TaskExecution>;
  getById(executionId: string): Promise<TaskExecution | null>;
  getByTaskAndScheduledFor(taskDefinitionId: string, scheduledFor: Date): Promise<TaskExecution | null>;
  getRunningByTask(taskDefinitionId: string): Promise<TaskExecution | null>;
  update(execution: TaskExecution): Promise<TaskExecution>;
  listByTask(taskDefinitionId: string): Promise<TaskExecution[]>;
  deleteTerminalExecutionsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
