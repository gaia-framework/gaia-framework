import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskResult,
} from "../../../../shared/runtime/maintenance/MaintenanceTask.js";
import type { ConnectedDeviceArtifactIngress } from "../../application/ports/services/ConnectedDeviceArtifactIngress.js";
import { DeviceTypes } from "../di/types.js";

@injectable()
export class ConnectedDeviceArtifactCleanupMaintenanceTask implements MaintenanceTask {
  readonly name = "connectedDevices.artifactCleanup";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(DeviceTypes.ConnectedDeviceArtifactIngress)
    private readonly artifacts: ConnectedDeviceArtifactIngress,
  ) {}

  get enabled(): boolean {
    return this.config.getOptionalBoolean("maintenance.tasks.connectedDevices.artifactCleanup.enabled") ?? true;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();
    const batchSize = this.config.getOptionalNumber(
      "maintenance.tasks.connectedDevices.artifactCleanup.batchSize",
    ) ?? 100;
    this.logger.debug("[ConnectedDeviceArtifactCleanupMaintenanceTask] Starting cleanup pass", {
      trigger: context.trigger,
      batchSize,
    });
    const processed = await this.artifacts.cleanupExpired(batchSize);
    return {
      summary: "Completed connected-device artifact cleanup pass",
      details: { trigger: context.trigger, processed },
    };
  }
}
