import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import type { EmbeddingRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingRepository.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { EmbeddingIndexingCycleResult, EmbeddingIndexingWorker } from "./EmbeddingIndexingWorker.js";

const MAX_RETRY_DELAY_MS = 60 * 60 * 1_000;
const FAILED_RETRY_DELAY_MS = 6 * 60 * 60 * 1_000;

@injectable()
export class EmbeddingIndexingWorkerImpl implements EmbeddingIndexingWorker {
  constructor(
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations: EmbeddingProjectionGenerationRepository,
    @inject(CoreTypes.EmbeddingRepository) private readonly embeddings: EmbeddingRepository,
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
  ) {}

  async runCycle(now: Date = new Date(), abortSignal?: AbortSignal): Promise<EmbeddingIndexingCycleResult> {
    const result = { reconciled: 0, claimed: 0, completed: 0, failed: 0, staleCompletions: 0, activated: 0 };
    const batchSize = this.positiveInteger("ai.embeddings.indexing.batchSize", 50);
    const leaseDurationMs = this.positiveInteger("ai.embeddings.indexing.leaseMs", 120_000);
    const maxAttempts = this.positiveInteger("ai.embeddings.indexing.maxAttempts", 8);
    const targets = await this.generations.listTargets("knowledge");

    for (const target of targets) {
      abortSignal?.throwIfAborted();
      const generation = target.buildingGeneration;
      if (!generation) continue;
      const space = await this.generations.getSpace(generation.embeddingSpaceKey);
      if (!space) continue;
      result.reconciled += await this.embeddings.reconcileGeneration(generation.id, target.scopeKey, space.key, batchSize);
      const leases = await this.embeddings.claimPendingGeneration({
        generationId: generation.id,
        userId: target.scopeKey,
        now,
        leaseDurationMs,
        limit: batchSize,
      });
      result.claimed += leases.length;

      for (const lease of leases) {
        abortSignal?.throwIfAborted();
        try {
          const projectionResults = await this.embeddingService.embedInSpace(lease.text, "document", space, abortSignal);
          if (projectionResults.length !== 1) throw new Error("embedding_projection_chunk_mismatch");
          const projection = projectionResults[0]!;
          const completed = await this.embeddings.completeGenerationProjection({
            lease,
            embedding: projection.embedding,
            dimension: space.dimension,
            indexedAt: now,
          });
          if (completed) result.completed += 1;
          else result.staleCompletions += 1;
        } catch (error) {
          if (abortSignal?.aborted) throw error;
          const failed = lease.attemptCount >= maxAttempts;
          await this.embeddings.failGenerationProjection({
            lease,
            errorCode: this.failureCode(error),
            nextAttemptAt: new Date(now.getTime() + this.retryDelay(lease.attemptCount, failed)),
            failed,
          });
          result.failed += 1;
        }
      }

      if (await this.tryActivate(target.scopeKey, generation.id)) result.activated += 1;
    }

    this.metrics.incrementCounter("gaia.embedding.indexing.cycles");
    this.metrics.incrementCounter("gaia.embedding.indexing.completed", result.completed);
    this.metrics.incrementCounter("gaia.embedding.indexing.failed", result.failed);
    this.metrics.incrementCounter("gaia.embedding.indexing.activated", result.activated);
    this.metrics.setGauge("gaia.embedding.indexing.claimed", result.claimed);
    return result;
  }

  private async tryActivate(scopeKey: string, generationId: string): Promise<boolean> {
    const coverage = await this.embeddings.getGenerationCoverage(generationId, scopeKey);
    let selfRetrievalValidated = coverage.requiredCount === 0;
    if (coverage.requiredCount > 0 && coverage.readyCount === coverage.requiredCount && coverage.failedCount === 0) {
      const sample = await this.embeddings.getReadyGenerationSample(generationId, scopeKey);
      if (sample) {
        const metric = (await this.generations.getSpace(sample.embeddingSpaceKey))?.metric;
        selfRetrievalValidated = metric
          ? await this.embeddings.validateGenerationSelfRetrieval(generationId, scopeKey, metric)
          : false;
      }
    }
    const activated = await this.generations.validateAndActivate({
      feature: "knowledge",
      scopeKey,
      generationId,
      ...coverage,
      selfRetrievalValidated,
      activationSoakMs: this.config.getOptionalNumber("ai.embeddings.activationSoakMs") ?? 0,
    });
    if (activated) this.logger.info("Knowledge embedding generation activated", { feature: "knowledge" });
    return activated;
  }

  private positiveInteger(key: string, fallback: number): number {
    const value = this.config.getOptionalNumber(key);
    return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  private retryDelay(attempt: number, failed: boolean): number {
    return failed ? FAILED_RETRY_DELAY_MS : Math.min(MAX_RETRY_DELAY_MS, 5_000 * 2 ** Math.max(0, attempt - 1));
  }

  private failureCode(error: unknown): string {
    const name = error instanceof Error ? error.name : "UnknownError";
    return name === "EmbeddingFailure" ? "embedding_provider_failure" : "embedding_projection_failure";
  }
}
