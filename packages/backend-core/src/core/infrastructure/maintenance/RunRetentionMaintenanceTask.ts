import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskResult,
} from "../../../shared/runtime/maintenance/MaintenanceTask.js";
import CoreTypes from "../di/types.js";
import { RunRetentionService } from "../../application/services/runs/RunRetentionService.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";

@injectable()
export class RunRetentionMaintenanceTask implements MaintenanceTask {
  readonly name = "runs.retention";

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunRetentionService)
    private readonly runRetentionService: RunRetentionService,
  ) {}

  get enabled(): boolean {
    return (
      this.configService.getOptionalBoolean(
        "maintenance.tasks.runs.retention.enabled",
      ) ?? true
    );
  }

  async run(
    context: MaintenanceTaskContext,
  ): Promise<MaintenanceTaskResult> {
    this.loggerService.debug("[RunRetentionMaintenanceTask] Starting run retention task", {
      trigger: context.trigger,
      now: context.now.toISOString(),
    });

    context.abortSignal?.throwIfAborted();
    const result = await this.runRetentionService.prune(context.now);
    context.abortSignal?.throwIfAborted();

    this.loggerService.debug("[RunRetentionMaintenanceTask] Finished run retention task", {
      trigger: context.trigger,
      now: context.now.toISOString(),
      ...result,
    });

    return {
      summary: "Completed run retention pass",
      details: {
        trigger: context.trigger,
        deletedLeases: result.deletedLeases,
        deletedSnapshots: result.deletedSnapshots,
        deletedRecoveryProjections: result.deletedRecoveryProjections,
        prunedToolInvocationProviderRefs: result.prunedToolInvocationProviderRefs,
        deletedEvents: result.deletedEvents,
        deletedRuns: result.deletedRuns,
      },
    };
  }
}
