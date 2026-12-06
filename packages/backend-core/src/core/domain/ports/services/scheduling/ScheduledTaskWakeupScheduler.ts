import { TaskDefinition } from "../../../models/tasks/TaskDefinition.js";

export interface ScheduledTaskWakeupTrigger {
  source: "in-memory" | "bullmq";
  taskId?: string;
  scheduledFor?: Date;
}

export interface ScheduledTaskWakeupScheduler {
  start(onWakeup: (trigger: ScheduledTaskWakeupTrigger) => Promise<void>): Promise<void>;
  stop(): Promise<void>;
  upsertTask(task: Pick<TaskDefinition, "id" | "nextTriggerAt">): Promise<void>;
  removeTask(taskId: string): Promise<void>;
}
