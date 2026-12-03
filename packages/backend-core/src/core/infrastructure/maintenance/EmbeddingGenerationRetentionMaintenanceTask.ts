import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { EmbeddingProjectionGenerationRepository } from "../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import type { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from "../../../shared/runtime/maintenance/MaintenanceTask.js";
import CoreTypes from "../di/types.js";

@injectable()
export class EmbeddingGenerationRetentionMaintenanceTask implements MaintenanceTask {
  readonly name = "embeddings.generation-retention";

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations: EmbeddingProjectionGenerationRepository,
  ) {}

  get enabled(): boolean {
    return (this.config.getOptionalNumber("ai.embeddings.generationRetentionDays") ?? 7) > 0;
  }

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    context.abortSignal?.throwIfAborted();
    const deleted = await this.generations.retireExpired(
      this.config.getOptionalNumber("ai.embeddings.generationRetentionDays") ?? 7,
      context.now,
    );
    return { summary: "Removed expired embedding generations", details: { deleted } };
  }
}
