import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { TaskDeliveryAttemptRepository } from "../../../domain/ports/repositories/tasks/TaskDeliveryAttemptRepository.js";
import { TaskExecutionRepository } from "../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import { TaskProcessingLeaseRepository } from "../../../domain/ports/repositories/tasks/TaskProcessingLeaseRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { TaskScheduleService } from "./TaskScheduleService.js";

export interface ScheduledTaskRetentionResult {
  deletedLeases: number;
  deletedExecutions: number;
  deletedDeliveryAttempts: number;
}

@injectable()
export class ScheduledTaskRetentionService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.TaskProcessingLeaseRepository)
    private readonly taskProcessingLeaseRepository: TaskProcessingLeaseRepository,
    @inject(CoreTypes.TaskExecutionRepository)
    private readonly taskExecutionRepository: TaskExecutionRepository,
    @inject(CoreTypes.TaskDeliveryAttemptRepository)
    private readonly taskDeliveryAttemptRepository: TaskDeliveryAttemptRepository,
    @inject(CoreTypes.TaskScheduleService)
    private readonly taskScheduleService: TaskScheduleService,
  ) {}

  async prune(now: Date): Promise<ScheduledTaskRetentionResult> {
    const batchSize = this.taskScheduleService.resolveRetentionBatchSize();
    const maxBatches = this.taskScheduleService.resolveRetentionMaxBatches();
    const leasesMaxAgeMs = this.configService.getOptionalNumber("maintenance.tasks.scheduledTasks.retention.leasesMaxAgeMs") ?? 86_400_000;
    const executionsMaxAgeMs = this.configService.getOptionalNumber("maintenance.tasks.scheduledTasks.retention.executionsMaxAgeMs") ?? 2_592_000_000;
    const deliveryAttemptsMaxAgeMs = this.configService.getOptionalNumber("maintenance.tasks.scheduledTasks.retention.deliveryAttemptsMaxAgeMs") ?? executionsMaxAgeMs;

    let deletedLeases = 0;
    let deletedExecutions = 0;
    let deletedDeliveryAttempts = 0;

    for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
      const [leaseBatch, executionBatch, deliveryBatch] = await Promise.all([
        this.taskProcessingLeaseRepository.deleteExpiredLeasesOlderThan(
          new Date(now.getTime() - leasesMaxAgeMs),
          batchSize,
        ),
        this.taskExecutionRepository.deleteTerminalExecutionsOlderThan(
          new Date(now.getTime() - executionsMaxAgeMs),
          batchSize,
        ),
        this.taskDeliveryAttemptRepository.deleteTerminalAttemptsOlderThan(
          new Date(now.getTime() - deliveryAttemptsMaxAgeMs),
          batchSize,
        ),
      ]);

      deletedLeases += leaseBatch;
      deletedExecutions += executionBatch;
      deletedDeliveryAttempts += deliveryBatch;

      if (leaseBatch < batchSize && executionBatch < batchSize && deliveryBatch < batchSize) {
        break;
      }
    }

    this.loggerService.debug("[ScheduledTaskRetentionService] Completed scheduled task retention pass", {
      deletedLeases,
      deletedExecutions,
      deletedDeliveryAttempts,
    });

    return {
      deletedLeases,
      deletedExecutions,
      deletedDeliveryAttempts,
    };
  }
}
