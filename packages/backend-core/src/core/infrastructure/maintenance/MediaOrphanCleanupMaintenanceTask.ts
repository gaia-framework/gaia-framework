import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskResult,
} from "../../../shared/runtime/maintenance/MaintenanceTask.js";
import type { MediaAppService } from "../../application/services/media/MediaAppService.js";
import CoreTypes from "../di/types.js";

@injectable()
export class MediaOrphanCleanupMaintenanceTask implements MaintenanceTask {
  readonly name = "media.orphan-cleanup";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.MediaAppService) private readonly mediaAppService: MediaAppService,
  ) {}

  get enabled(): boolean {
    return this.configService.getBoolean("objectStorage.enabled")
      && (this.configService.getOptionalBoolean("maintenance.tasks.media.orphanCleanup.enabled") ?? true);
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();
    const gracePeriodMs = this.configService.getOptionalNumber(
      "maintenance.tasks.media.orphanCleanup.gracePeriodMs",
    ) ?? 86_400_000;
    const result = await this.mediaAppService.cleanupOrphanMedia({
      olderThan: new Date(Date.now() - gracePeriodMs),
      batchSize: this.configService.getOptionalNumber(
        "maintenance.tasks.media.orphanCleanup.batchSize",
      ) ?? 100,
      maxBatches: this.configService.getOptionalNumber(
        "maintenance.tasks.media.orphanCleanup.maxBatchesPerRun",
      ) ?? 5,
      abortSignal: context.abortSignal,
    });
    return {
      summary: "Cleaned eligible orphan media",
      details: { ...result },
    };
  }
}
