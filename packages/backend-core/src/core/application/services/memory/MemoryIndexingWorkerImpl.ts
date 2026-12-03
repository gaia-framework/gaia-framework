import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { MemoryEmbeddingProjectionLease } from "../../../domain/models/memories/MemoryEmbeddingProjection.js";
import { MemoryEmbeddingProjectionRepository } from "../../../domain/ports/repositories/knowledge/MemoryEmbeddingProjectionRepository.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MemoryEmbeddingIndexer } from "./MemoryEmbeddingIndexer.js";
import { MemoryIndexingCycleResult, MemoryIndexingWorker } from "./MemoryIndexingWorker.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";

const FAILED_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1_000;

@injectable()
export class MemoryIndexingWorkerImpl implements MemoryIndexingWorker {
  constructor(
    @inject(CoreTypes.MemoryEmbeddingProjectionRepository)
    private readonly projectionRepository: MemoryEmbeddingProjectionRepository,
    @inject(CoreTypes.MemoryEmbeddingIndexer)
    private readonly indexer: MemoryEmbeddingIndexer,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.EmbeddingProjectionGenerationRepository) private readonly generations: EmbeddingProjectionGenerationRepository,
  ) {}

  async runCycle(now: Date = new Date(), abortSignal?: AbortSignal): Promise<MemoryIndexingCycleResult> {
    const batchSize = this.getPositiveInteger("memory.indexing.batchSize", 50);
    const leaseDurationMs = this.getPositiveInteger("memory.indexing.leaseDurationMs", 60_000);
    const work = (await this.generations.listTargets("memory")).flatMap(target => [target.activeGeneration, target.buildingGeneration]
      .filter((generation): generation is NonNullable<typeof generation> => Boolean(generation))
      .map(generation => ({ target, generation })));
    const leases: MemoryEmbeddingProjectionLease[] = [];
    let reconciled = 0;
    for (const { target, generation } of work) {
      const space = await this.generations.getSpace(generation.embeddingSpaceKey);
      if (!space) continue;
      reconciled += await this.projectionRepository.ensurePendingProjections(space.model, batchSize, generation.id, space.key, target.scopeKey);
      leases.push(...await this.projectionRepository.claimPendingProjections({ model: space.model, generationId: generation.id, limit: Math.max(0, batchSize - leases.length), leaseDurationMs, now }));
      if (leases.length >= batchSize) break;
    }

    const result = {
      reconciled,
      claimed: leases.length,
      completed: 0,
      failed: 0,
      staleCompletions: 0,
    };
    for (const group of this.partition(leases, 4)) {
      abortSignal?.throwIfAborted();
      await Promise.all(group.map(lease => this.processLease(lease, result, now, leaseDurationMs, abortSignal)));
    }

    this.metricsService.incrementCounter("gaia.memory.indexing.cycles");
    this.metricsService.incrementCounter("gaia.memory.indexing.completed", result.completed);
    this.metricsService.incrementCounter("gaia.memory.indexing.failed", result.failed);
    this.metricsService.incrementCounter(
      "gaia.memory.indexing.lease_recoveries",
      leases.filter(lease => lease.recoveredLease).length,
    );
    this.metricsService.setGauge("gaia.memory.indexing.claimed", result.claimed);
    try {
      for (const key of new Set(leases.map(lease => lease.generationId ?? lease.model))) await this.recordProjectionMetrics(key, now);
      await this.activateCompleteBuildingGenerations(work);
    } catch (error) {
      this.loggerService.warn("Memory projection metrics are unavailable", {
        reason: error instanceof Error ? error.message : "Unknown projection metrics error",
      });
    }
    return result;
  }

  private async processLease(
    lease: MemoryEmbeddingProjectionLease,
    result: { completed: number; failed: number; staleCompletions: number },
    now: Date,
    leaseDurationMs: number,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const heartbeat = startLeaseHeartbeat({
      targetIds: [lease.memoryId],
      leaseDurationMs,
      renew: async (_ids, leaseExpiresAt) => await this.projectionRepository.renewProjectionLease({
        memoryId: lease.memoryId,
        generationId: lease.generationId,
        model: lease.model,
        contentHash: lease.contentHash,
        leaseToken: lease.leaseToken,
        now: new Date(),
        leaseExpiresAt,
      }) ? 1 : 0,
      lostError: "memory_indexing_lease_lost",
      renewalError: "memory_indexing_lease_renewal_failed",
    });
    const processingSignal = abortSignal ? AbortSignal.any([abortSignal, heartbeat.signal]) : heartbeat.signal;
    try {
      if (await this.indexer.index(lease, processingSignal)) {
        await heartbeat.assertOwned();
        result.completed += 1;
      } else {
        result.staleCompletions += 1;
      }
    } catch (error) {
      if (heartbeat.signal.aborted || abortSignal?.aborted) {
        result.staleCompletions += 1;
        return;
      }
      result.failed += 1;
      const maxAttempts = this.getPositiveInteger("memory.indexing.maxAttempts", 8);
      const parked = lease.attemptCount >= maxAttempts;
      const retryDelayMs = parked
        ? FAILED_RETRY_INTERVAL_MS
        : Math.min(MAX_RETRY_DELAY_MS, 5_000 * 2 ** Math.max(0, lease.attemptCount - 1));
      await this.projectionRepository.failProjection({
        memoryId: lease.memoryId,
        generationId: lease.generationId,
        model: lease.model,
        contentHash: lease.contentHash,
        leaseToken: lease.leaseToken,
        errorCode: this.classifyError(error),
        nextAttemptAt: new Date(now.getTime() + retryDelayMs),
        failed: parked,
      });
      this.loggerService.warn("Memory embedding projection failed", {
        attemptCount: lease.attemptCount,
        parked,
        errorCode: this.classifyError(error),
      });
    } finally {
      heartbeat.release(lease.memoryId);
      await heartbeat.stop();
    }
  }

  private classifyError(error: unknown): string {
    if (error instanceof Error && error.message.toLocaleLowerCase().includes("vector")) {
      return "invalid_embedding";
    }
    if (error instanceof Error && error.message.toLocaleLowerCase().includes("model")) {
      return "embedding_model_error";
    }
    return "embedding_provider_error";
  }

  private async recordProjectionMetrics(generationId: string, now: Date): Promise<void> {
    const stats = await this.projectionRepository.getProjectionStats(generationId);
    this.metricsService.setGauge("gaia.memory.indexing.queue_depth", stats.pending + stats.processing + stats.failed);
    this.metricsService.setGauge("gaia.memory.indexing.ready", stats.ready);
    this.metricsService.setGauge("gaia.memory.indexing.failed_projections", stats.failed);
    this.metricsService.setGauge(
      "gaia.memory.indexing.lag_ms",
      stats.oldestPendingAt ? Math.max(0, now.getTime() - stats.oldestPendingAt.getTime()) : 0,
    );
  }

  private async activateCompleteBuildingGenerations(
    work: readonly { target: { scopeKey: string; buildingGeneration?: { id: string } | null }; generation: { id: string } }[],
  ): Promise<void> {
    for (const { target, generation } of work) {
      if (target.buildingGeneration?.id !== generation.id) continue;
      const stats = await this.projectionRepository.getProjectionStats(generation.id);
      const requiredCount = stats.required ?? (stats.pending + stats.processing + stats.ready + stats.failed);
      await this.generations.validateAndActivate({
        feature: "memory",
        scopeKey: target.scopeKey,
        generationId: generation.id,
        requiredCount,
        readyCount: stats.ready,
        failedCount: stats.failed,
        selfRetrievalValidated: requiredCount === 0 || (stats.ready === requiredCount && await this.projectionRepository.validateSelfRetrieval(generation.id)),
        activationSoakMs: this.configService.getOptionalNumber("ai.embeddings.activationSoakMs") ?? 0,
      });
    }
  }

  private partition<T>(values: readonly T[], size: number): T[][] {
    const groups: T[][] = [];
    for (let index = 0; index < values.length; index += size) {
      groups.push(values.slice(index, index + size));
    }
    return groups;
  }

  private getPositiveInteger(key: string, fallback: number): number {
    const configured = this.configService.getOptionalNumber(key);
    return configured !== undefined && Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : fallback;
  }
}
