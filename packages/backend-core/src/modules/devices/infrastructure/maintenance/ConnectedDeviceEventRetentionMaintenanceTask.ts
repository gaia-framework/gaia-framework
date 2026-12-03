import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from "../../../../shared/runtime/maintenance/MaintenanceTask.js";
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../di/types.js";

@injectable()
export class ConnectedDeviceEventRetentionMaintenanceTask implements MaintenanceTask {
  readonly name = "connectedDevices.eventRetention";

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(DeviceTypes.ConnectedDeviceAppService)
    private readonly connectedDeviceAppService: ConnectedDeviceAppService,
  ) {}

  get enabled(): boolean {
    return this.configService.getOptionalBoolean("maintenance.tasks.connectedDevices.eventRetention.enabled") ?? true;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    const eventsMaxAgeMs = this.configService.getOptionalNumber("maintenance.tasks.connectedDevices.eventRetention.eventsMaxAgeMs")
      ?? 30 * 24 * 60 * 60 * 1000;
    const maxEventsPerDevice = this.configService.getOptionalNumber("maintenance.tasks.connectedDevices.eventRetention.maxEventsPerDevice")
      ?? 10_000;
    const batchSize = this.configService.getOptionalNumber("maintenance.tasks.connectedDevices.eventRetention.batchSize")
      ?? 1_000;
    const maxBatches = this.configService.getOptionalNumber("maintenance.tasks.connectedDevices.eventRetention.maxBatchesPerRun")
      ?? 10;

    this.loggerService.debug("[ConnectedDeviceEventRetentionMaintenanceTask] Starting event retention pass", {
      trigger: context.trigger,
      now: context.now.toISOString(),
      eventsMaxAgeMs,
      maxEventsPerDevice,
      batchSize,
      maxBatches,
    });

    const result = await this.connectedDeviceAppService.pruneEvents({
      olderThan: new Date(context.now.getTime() - eventsMaxAgeMs),
      maxEventsPerDevice,
      batchSize,
      maxBatches,
      abortSignal: context.abortSignal,
    });

    return {
      summary: "Completed connected-device event retention pass",
      details: {
        trigger: context.trigger,
        deletedOldEvents: result.deletedOldEvents,
        deletedOverflowEvents: result.deletedOverflowEvents,
      },
    };
  }
}
