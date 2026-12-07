import { inject, injectable } from "inversify";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import {
  ScheduledTaskWakeupScheduler,
  ScheduledTaskWakeupTrigger,
} from "../../../domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class InMemoryScheduledTaskWakeupScheduler implements ScheduledTaskWakeupScheduler {
  private static readonly MAX_TIMEOUT_MS = 2_147_483_647;

  private readonly taskScheduleById = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private armedTaskId?: string;
  private armedScheduledFor?: number;
  private wakeupHandler?: (trigger: ScheduledTaskWakeupTrigger) => Promise<void>;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async start(onWakeup: (trigger: ScheduledTaskWakeupTrigger) => Promise<void>): Promise<void> {
    this.wakeupHandler = onWakeup;
  }

  async stop(): Promise<void> {
    this.clearTimer();
    this.taskScheduleById.clear();
    this.wakeupHandler = undefined;
  }

  async upsertTask(task: Pick<TaskDefinition, "id" | "nextTriggerAt">): Promise<void> {
    this.taskScheduleById.set(task.id, task.nextTriggerAt.getTime());
    this.rearmTimer();

    this.loggerService.debug("[InMemoryScheduledTaskWakeupScheduler] Scheduled in-memory wakeup", {
      taskId: task.id,
      nextTriggerAt: task.nextTriggerAt.toISOString(),
    });
  }

  async removeTask(taskId: string): Promise<void> {
    const didDelete = this.taskScheduleById.delete(taskId);
    if (!didDelete) {
      return;
    }

    if (this.armedTaskId === taskId) {
      this.rearmTimer();
    }
  }

  private rearmTimer(): void {
    this.clearTimer();

    const next = this.findNextTask();
    if (!next) {
      return;
    }

    this.armTimer(next.taskId, next.scheduledFor);
  }

  private armTimer(taskId: string, scheduledFor: number): void {
    const remainingDelayMs = scheduledFor - Date.now();
    const chunkDelayMs = Math.min(
      Math.max(remainingDelayMs, 0),
      InMemoryScheduledTaskWakeupScheduler.MAX_TIMEOUT_MS,
    );

    this.armedTaskId = taskId;
    this.armedScheduledFor = scheduledFor;
    this.timer = setTimeout(() => {
      void this.handleTimerFired(taskId, scheduledFor);
    }, chunkDelayMs);
    this.timer.unref?.();
  }

  private async handleTimerFired(taskId: string, scheduledFor: number): Promise<void> {
    this.clearTimer();

    const persistedSchedule = this.taskScheduleById.get(taskId);
    if (persistedSchedule === undefined || persistedSchedule !== scheduledFor) {
      this.rearmTimer();
      return;
    }

    const nextRemainingDelayMs = scheduledFor - Date.now();
    if (nextRemainingDelayMs > 0) {
      this.armTimer(taskId, scheduledFor);
      return;
    }

    this.taskScheduleById.delete(taskId);
    const trigger: ScheduledTaskWakeupTrigger = {
      source: "in-memory",
      taskId,
      scheduledFor: new Date(scheduledFor),
    };

    this.rearmTimer();
    await this.emitWakeup(trigger);
  }

  private findNextTask(): { taskId: string; scheduledFor: number } | null {
    let nextTaskId: string | undefined;
    let nextScheduledFor = Number.POSITIVE_INFINITY;

    for (const [taskId, scheduledFor] of this.taskScheduleById.entries()) {
      if (
        scheduledFor < nextScheduledFor ||
        (scheduledFor === nextScheduledFor && (nextTaskId === undefined || taskId.localeCompare(nextTaskId) < 0))
      ) {
        nextTaskId = taskId;
        nextScheduledFor = scheduledFor;
      }
    }

    if (!nextTaskId) {
      return null;
    }

    return {
      taskId: nextTaskId,
      scheduledFor: nextScheduledFor,
    };
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }

    this.armedTaskId = undefined;
    this.armedScheduledFor = undefined;
  }

  private async emitWakeup(trigger: ScheduledTaskWakeupTrigger): Promise<void> {
    if (!this.wakeupHandler) {
      return;
    }

    try {
      await this.wakeupHandler(trigger);
    } catch (error: any) {
      this.loggerService.error("[InMemoryScheduledTaskWakeupScheduler] Wakeup handler failed", {
        taskId: trigger.taskId,
        error: error?.message || String(error),
      });
    }
  }
}
