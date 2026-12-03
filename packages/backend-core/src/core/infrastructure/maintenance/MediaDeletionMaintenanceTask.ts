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
export class MediaDeletionMaintenanceTask implements MaintenanceTask {
  readonly name = "media.deletion-retry";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.MediaAppService) private readonly mediaAppService: MediaAppService,
  ) {}

  get enabled(): boolean {
    return this.configService.getBoolean("objectStorage.enabled");
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();
    const result = await this.mediaAppService.retryPendingDeletions({
      limit: 100,
      abortSignal: context.abortSignal,
    });
    return {
      summary: "Retried pending media deletion",
      details: {
        attempted: result.attempted,
        deleted: result.deleted,
        deferred: result.deferred,
      },
    };
  }
}
