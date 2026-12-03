import { inject, injectable } from "inversify";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { TaskProcessingLeaseRepository } from "../../../domain/ports/repositories/tasks/TaskProcessingLeaseRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ScheduledTaskProcessor } from "./ScheduledTaskProcessor.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";

@injectable()
export class ScheduledTaskWorkerService {
  constructor(
    @inject(CoreTypes.TaskDefinitionRepository)
    private readonly taskDefinitionRepository: TaskDefinitionRepository,
    @inject(CoreTypes.TaskProcessingLeaseRepository)
    private readonly taskProcessingLeaseRepository: TaskProcessingLeaseRepository,
    @inject(CoreTypes.ScheduledTaskProcessor)
    private readonly scheduledTaskProcessor: ScheduledTaskProcessor,
    @inject(CoreTypes.TaskScheduleService)
    private readonly taskScheduleService: TaskScheduleService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async runCycle(ownerId: string, now: Date = new Date(), abortSignal?: AbortSignal): Promise<void> {
    const dueTasks = await this.taskDefinitionRepository.listDueTasks(
      now,
      this.taskScheduleService.resolvePollLimit(),
    );

    if (dueTasks.length === 0) {
      this.loggerService.debug("[ScheduledTaskWorkerService] No due scheduled tasks found", {
        now: now.toISOString(),
      });
      return;
    }

    this.loggerService.info("[ScheduledTaskWorkerService] Processing due scheduled tasks", {
      ownerId,
      now: now.toISOString(),
      dueTaskCount: dueTasks.length,
    });

    for (const task of dueTasks) {
      abortSignal?.throwIfAborted();
      const leaseDurationMs = this.taskScheduleService.resolveLeaseDurationMs();
      const acquired = await this.taskProcessingLeaseRepository.tryAcquire(
        task.id,
        ownerId,
        now,
        new Date(now.getTime() + leaseDurationMs),
      );

      if (!acquired) {
        this.loggerService.debug("[ScheduledTaskWorkerService] Skipping task because another worker holds the lease", {
          ownerId,
          taskId: task.id,
        });
        continue;
      }

      const authoritativeTask = await this.taskDefinitionRepository.getById(task.id);
      if (authoritativeTask?.status !== "active") {
        await this.taskProcessingLeaseRepository.release(task.id, ownerId);
        continue;
      }

      const heartbeat = startLeaseHeartbeat({
        targetIds: [task.id],
        leaseDurationMs,
        renew: async (_taskIds, leaseExpiresAt) =>
          await this.taskProcessingLeaseRepository.renew(
            task.id,
            ownerId,
            new Date(),
            leaseExpiresAt,
          ) ? 1 : 0,
        lostError: "scheduled_task_processing_lease_lost",
        renewalError: "scheduled_task_processing_lease_renewal_failed",
      });
      const processingSignal = abortSignal
        ? AbortSignal.any([abortSignal, heartbeat.signal])
        : heartbeat.signal;
      try {
        await this.scheduledTaskProcessor.process(authoritativeTask, processingSignal);
        await heartbeat.assertOwned();
      } catch (error: any) {
        this.loggerService.error("[ScheduledTaskWorkerService] Scheduled task processing failed", {
          ownerId,
          taskId: task.id,
          category: error instanceof Error ? error.name : "unknown_error",
        });
      } finally {
        heartbeat.release(task.id);
        await heartbeat.stop();
        await this.taskProcessingLeaseRepository.release(task.id, ownerId);
      }
    }
  }
}
