import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskResult,
} from "../../../shared/runtime/maintenance/MaintenanceTask.js";
import { ScheduledTaskRetentionService } from "../../application/services/tasks/ScheduledTaskRetentionService.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import CoreTypes from "../di/types.js";

@injectable()
export class ScheduledTaskRetentionMaintenanceTask implements MaintenanceTask {
  readonly name = "scheduledTasks.retention";

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ScheduledTaskRetentionService)
    private readonly scheduledTaskRetentionService: ScheduledTaskRetentionService,
  ) {}

  get enabled(): boolean {
    return (
      this.configService.getOptionalBoolean(
        "maintenance.tasks.scheduledTasks.retention.enabled",
      ) ?? true
    );
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    this.loggerService.debug("[ScheduledTaskRetentionMaintenanceTask] Starting scheduled task retention task", {
      trigger: context.trigger,
      now: context.now.toISOString(),
    });

    context.abortSignal?.throwIfAborted();
    const result = await this.scheduledTaskRetentionService.prune(context.now);
    context.abortSignal?.throwIfAborted();

    this.loggerService.debug("[ScheduledTaskRetentionMaintenanceTask] Finished scheduled task retention task", {
      trigger: context.trigger,
      now: context.now.toISOString(),
      ...result,
    });

    return {
      summary: "Completed scheduled task retention pass",
      details: {
        trigger: context.trigger,
        deletedLeases: result.deletedLeases,
        deletedExecutions: result.deletedExecutions,
        deletedDeliveryAttempts: result.deletedDeliveryAttempts,
      },
    };
  }
}
