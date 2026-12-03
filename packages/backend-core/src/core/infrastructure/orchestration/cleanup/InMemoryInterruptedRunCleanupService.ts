import { inject, injectable, optional } from "inversify";
import { v4 as uuidv4 } from "uuid";
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { Run } from "../../../domain/models/runs/Run.js";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import { RunEventSequenceGenerator } from "../../../domain/services/runs/RunEventSequenceGenerator.js";
import { RunRecoveryProjectionService } from "../../../domain/services/runs/RunRecoveryProjectionService.js";
import CoreTypes from "../../di/types.js";
import type { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";

import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';

const DEFAULT_STALE_AFTER_MS = 60_000;
const DEFAULT_BATCH_SIZE = 100;
const MIN_STALE_AFTER_MS = 5_000;
const INTERRUPTED_RUN_ERROR_MESSAGE = "Run was interrupted by backend restart or worker loss.";
const CLEANUP_REASON = "in_memory_startup_cleanup";

@injectable()
export class InMemoryInterruptedRunCleanupService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.RunRepository)
    private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunEventRepository)
    private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.RunEventSequenceGenerator)
    private readonly runEventSequenceGenerator: RunEventSequenceGenerator,
    @inject(CoreTypes.RunRecoveryProjectionService)
    private readonly runRecoveryProjectionService: RunRecoveryProjectionService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunExecutionSnapshotRepository) @optional()
    private readonly snapshots?: RunExecutionSnapshotRepository,
  ) {}

  async startStartupCleanup(): Promise<WorkerHostHandle> {
    if (!this.shouldRunCleanup()) {
      return { stop: async () => {} };
    }

    // Capture before worker admission. Never use a moving cutoff after startup.
    const startupCutoff = new Date(Date.now() - 1);
    await this.failInterruptedRunsOnStartup();

    const candidates = await this.listCleanupCandidates(startupCutoff);
    if (!candidates.length) {
      return { stop: async () => {} };
    }

    let stopped = false;
    let pending: Promise<void> | undefined;
    const timer = setTimeout(() => {
      pending = this.recheckStartupCandidates(candidates, () => stopped).catch(error => {
        this.loggerService.error("[InMemoryInterruptedRunCleanupService] Startup recheck failed", {
          errorType: error instanceof Error ? error.name : "unknown",
        });
      });
    }, this.getStaleAfterMs());
    timer.unref();

    return {
      stop: async () => {
        stopped = true;
        clearTimeout(timer);
        await pending;
      },
    };
  }

  private async recheckStartupCandidates(candidates: Run[], stopped: () => boolean): Promise<void> {
    let failedCount = 0;
    for (const candidate of candidates) {
      if (stopped()) {
        break;
      }

      // A resumed/updated Run or a newly pending approval must survive the recheck.
      if (await this.failCandidate(candidate, new Date(candidate.updatedAt))) {
        failedCount += 1;
      }
    }

    this.loggerService.info("[InMemoryInterruptedRunCleanupService] Startup recheck completed", {
      candidateCount: candidates.length,
      failedCount,
    });
  }

  async failInterruptedRunsOnStartup(): Promise<number> {
    if (!this.shouldRunCleanup()) {
      this.loggerService.debug("[InMemoryInterruptedRunCleanupService] Startup cleanup skipped for durable run mode or disabled config");
      return 0;
    }

    const staleAfterMs = this.getStaleAfterMs();
    const batchSize = this.getBatchSize();
    const cutoff = new Date(Date.now() - staleAfterMs);
    const startedAt = Date.now();

    this.loggerService.info("[InMemoryInterruptedRunCleanupService] Scanning for interrupted in-memory runs", {
      cutoff: cutoff.toISOString(),
      staleAfterMs,
      batchSize,
    });

    const candidates = await this.listCleanupCandidates(cutoff);

    let failedCount = 0;
    let skippedCount = 0;

    for (const candidate of candidates) {
      if (await this.failCandidate(candidate, cutoff)) {
        failedCount += 1;
      } else {
        skippedCount += 1;
      }
    }

    this.metricsService.recordHistogram(
      "run_interrupted_in_memory_cleanup_duration_ms",
      Date.now() - startedAt,
      { batch_size: batchSize },
    );

    this.loggerService.info("[InMemoryInterruptedRunCleanupService] Startup cleanup completed", {
      candidateCount: candidates.length,
      failedCount,
      skippedCount,
      durationMs: Date.now() - startedAt,
    });

    return failedCount;
  }

  private async listCleanupCandidates(updatedBefore: Date): Promise<Run[]> {
    const limit = this.getBatchSize();
    const candidates: Run[] = [];
    let after: { id: string } | undefined;
    for (;;) {
      const page = await this.runRepository.listStaleInterruptedInMemoryRuns({
        updatedBefore, limit, ...(after ? { after } : {}),
      });
      for (const candidate of page) {
        const snapshot = await this.snapshots?.getByRunId(candidate.id);
        if (!snapshot?.input.execution?.durable) candidates.push(candidate);
        if (candidates.length === limit) return candidates;
      }
      if (page.length < limit) return candidates;
      const last = page[page.length - 1];
      after = { id: last.id };
    }
  }

  private async failCandidate(candidate: Run, cutoff: Date): Promise<boolean> {
    const snapshot = await this.snapshots?.getByRunId(candidate.id);

    if (snapshot?.input.execution?.durable) return false;

    const failedAt = new Date();
    const failedRun = await this.runRepository.failStaleInterruptedInMemoryRun(
      candidate.id,
      cutoff,
      INTERRUPTED_RUN_ERROR_MESSAGE,
      failedAt,
    );
    if (!failedRun) {
      return false;
    }

    const event = await this.createRunFailedEvent(failedRun, failedAt);
    await this.runEventRepository.append(event);
    await this.runRecoveryProjectionService.applyEvent(failedRun, event);
    await this.runEventSequenceGenerator.clear(failedRun.id);

    this.metricsService.incrementCounter("runs_interrupted_in_memory_failed_total", 1);
    this.loggerService.warn("[InMemoryInterruptedRunCleanupService] Failed interrupted in-memory run", {
      runId: failedRun.id,
      previousStatus: candidate.status,
      previousStatusDetail: candidate.statusDetail ?? null,
      previousUpdatedAt: new Date(candidate.updatedAt).toISOString(),
      failedAt: failedAt.toISOString(),
    });
    return true;
  }

  private shouldRunCleanup(): boolean {
    const enabled = this.configService.getOptionalBoolean("runs.inMemory.failInterruptedRunsOnStartup.enabled") ?? true;
    if (!enabled) {
      return false;
    }

    const redisEnabled = this.configService.getOptionalBoolean("cache.redis.enabled") ?? false;
    const queueProvider = this.configService.getOptionalString("queues.defaultProvider") ?? "memory";
    return !redisEnabled || queueProvider !== "bullmq";
  }

  private getStaleAfterMs(): number {
    const configured = this.configService.getOptionalNumber("runs.inMemory.failInterruptedRunsOnStartup.staleAfterMs") ?? DEFAULT_STALE_AFTER_MS;
    return Math.max(MIN_STALE_AFTER_MS, configured);
  }

  private getBatchSize(): number {
    const configured = this.configService.getOptionalNumber("runs.inMemory.failInterruptedRunsOnStartup.batchSize") ?? DEFAULT_BATCH_SIZE;
    return Math.max(1, Math.floor(configured));
  }

  private async createRunFailedEvent(
    run: Run,
    failedAt: Date,
  ): Promise<RunEvent> {
    const existingEvents = await this.runEventRepository.list(run.id);
    const latestSequence = existingEvents.reduce(
      (latest, event) => Math.max(latest, event.sequence),
      0,
    );

    await this.runEventSequenceGenerator.initialize(run.id, latestSequence);

    return {
      id: uuidv4(),
      runId: run.id,
      sequence: await this.runEventSequenceGenerator.next(run.id),
      type: "run.failed",
      payload: {
        runId: run.id,
        error: INTERRUPTED_RUN_ERROR_MESSAGE,
        reason: CLEANUP_REASON,
      },
      createdAt: failedAt,
    };
  }
}
