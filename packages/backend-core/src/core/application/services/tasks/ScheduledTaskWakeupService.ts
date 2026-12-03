import { inject, injectable } from "inversify";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ScheduledTaskWakeupScheduler } from "../../../domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";

@injectable()
export class ScheduledTaskWakeupService {
  constructor(
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.ScheduledTaskWakeupScheduler)
    private readonly wakeupScheduler: ScheduledTaskWakeupScheduler,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async scheduleTask(task: TaskDefinition): Promise<void> {
    if (task.status !== "active") {
      await this.unscheduleTask(task.id);
      return;
    }

    await this.wakeupScheduler.upsertTask(task);
    this.loggerService.debug("[ScheduledTaskWakeupService] Scheduled wakeup for task", {
      taskId: task.id,
      nextTriggerAt: task.nextTriggerAt.toISOString(),
    });
  }

  async unscheduleTask(taskId: string): Promise<void> {
    await this.wakeupScheduler.removeTask(taskId);
    this.loggerService.debug("[ScheduledTaskWakeupService] Removed wakeup for task", {
      taskId,
    });
  }

  async rehydrateActiveTasks(_now: Date = new Date()): Promise<number> {
    const batchSize = this.configService.getOptionalNumber("scheduledTasks.rehydrateBatchSize") ?? 500;
    let offset = 0;
    let scheduledCount = 0;
    while (true) {
      const tasks = await this.taskDefinitionRepository.listActiveTasks(batchSize, offset);
      if (tasks.length === 0) {
        break;
      }

      for (const task of tasks) {
        await this.wakeupScheduler.upsertTask(task);
        scheduledCount += 1;
      }

      offset += tasks.length;
      if (tasks.length < batchSize) {
        break;
      }
    }

    this.loggerService.info("[ScheduledTaskWakeupService] Rehydrated scheduled task wakeups", {
      scheduledCount,
    });

    return scheduledCount;
  }
}
