import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { RunEventRepository } from "../../../domain/ports/repositories/runs/RunEventRepository.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { RunProcessingLeaseRepository } from "../../../domain/ports/repositories/runs/RunProcessingLeaseRepository.js";
import { RunRecoveryProjectionRepository } from "../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { ToolInvocationRepository } from "../../../domain/ports/repositories/tools/ToolInvocationRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import {
  RunRetentionResult,
  RunRetentionService,
} from "./RunRetentionService.js";

interface RetentionCategoryOptions {
  label: string;
  batchSize: number;
  maxBatchesPerRun: number;
  cutoff?: Date;
  pruneBatch: (cutoff: Date, limit: number) => Promise<number>;
}

@injectable()
export class RunRetentionServiceImpl implements RunRetentionService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunRepository)
    private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunEventRepository)
    private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository)
    private readonly runExecutionSnapshotRepository: RunExecutionSnapshotRepository,
    @inject(CoreTypes.RunRecoveryProjectionRepository)
    private readonly runRecoveryProjectionRepository: RunRecoveryProjectionRepository,
    @inject(CoreTypes.RunProcessingLeaseRepository)
    private readonly runProcessingLeaseRepository: RunProcessingLeaseRepository,
    @inject(CoreTypes.ToolInvocationRepository)
    private readonly toolInvocationRepository: ToolInvocationRepository,
  ) {}

  async prune(now: Date = new Date()): Promise<RunRetentionResult> {
    if (!this.isEnabled()) {
      this.loggerService.debug(
        "[RunRetentionService] Run retention is disabled; skipping retention pass",
      );
      return this.emptyResult();
    }

    const batchSize = this.getNumber(
      "maintenance.tasks.runs.retention.batchSize",
      500,
    );
    const maxBatchesPerRun = this.getNumber(
      "maintenance.tasks.runs.retention.maxBatchesPerRun",
      10,
    );

    this.loggerService.debug("[RunRetentionService] Starting run retention pass", {
      now: now.toISOString(),
      batchSize,
      maxBatchesPerRun,
      leasesCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.leasesMaxAgeMs",
      )?.toISOString(),
      snapshotsCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.snapshotsMaxAgeMs",
      )?.toISOString(),
      recoveryProjectionsCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.recoveryProjectionsMaxAgeMs",
      )?.toISOString(),
      toolInvocationProviderRefsCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.toolInvocationProviderRefsMaxAgeMs",
      )?.toISOString(),
      eventsCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.eventsMaxAgeMs",
      )?.toISOString(),
      runsCutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.runsMaxAgeMs",
      )?.toISOString(),
    });

    const result: RunRetentionResult = {
      deletedLeases: await this.pruneCategory({
        label: "expired leases",
        batchSize,
        maxBatchesPerRun,
        cutoff: this.getCutoff(
          now,
          "maintenance.tasks.runs.retention.leasesMaxAgeMs",
        ),
        pruneBatch: (cutoff, limit) =>
          this.runProcessingLeaseRepository.deleteExpiredLeasesOlderThan(
            cutoff,
            limit,
          ),
      }),
      deletedSnapshots: 0,
      deletedRecoveryProjections: 0,
      prunedToolInvocationProviderRefs: 0,
      deletedEvents: 0,
      deletedRuns: 0,
    };

    result.deletedSnapshots = await this.pruneCategory({
      label: "terminal snapshots",
      batchSize,
      maxBatchesPerRun,
      cutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.snapshotsMaxAgeMs",
      ),
      pruneBatch: (cutoff, limit) =>
        this.runExecutionSnapshotRepository.deleteTerminalSnapshotsOlderThan(
          cutoff,
          limit,
        ),
    });

    result.deletedRecoveryProjections = await this.pruneCategory({
      label: "terminal recovery projections",
      batchSize,
      maxBatchesPerRun,
      cutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.recoveryProjectionsMaxAgeMs",
      ),
      pruneBatch: (cutoff, limit) =>
        this.runRecoveryProjectionRepository.deleteTerminalProjectionsOlderThan(
          cutoff,
          limit,
        ),
    });

    result.prunedToolInvocationProviderRefs = await this.pruneCategory({
      label: "terminal tool invocation provider refs",
      batchSize,
      maxBatchesPerRun,
      cutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.toolInvocationProviderRefsMaxAgeMs",
      ),
      pruneBatch: (cutoff, limit) =>
        this.toolInvocationRepository.pruneProviderRefsForTerminalRuns(
          cutoff,
          limit,
        ),
    });

    result.deletedEvents = await this.pruneCategory({
      label: "terminal events",
      batchSize,
      maxBatchesPerRun,
      cutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.eventsMaxAgeMs",
      ),
      pruneBatch: (cutoff, limit) =>
        this.runEventRepository.deleteTerminalRunEventsOlderThan(cutoff, limit),
    });

    result.deletedRuns = await this.pruneCategory({
      label: "terminal runs",
      batchSize,
      maxBatchesPerRun,
      cutoff: this.getCutoff(
        now,
        "maintenance.tasks.runs.retention.runsMaxAgeMs",
      ),
      pruneBatch: (cutoff, limit) =>
        this.runRepository.deleteTerminalRunsOlderThan(cutoff, limit),
    });

    const hasDeletes = Object.values(result).some((value) => value > 0);

    this.loggerService[hasDeletes ? "info" : "debug"](
      "[RunRetentionService] Completed run retention pass",
      {
        now: now.toISOString(),
        batchSize,
        maxBatchesPerRun,
        ...result,
      },
    );

    return result;
  }

  private async pruneCategory(
    options: RetentionCategoryOptions,
  ): Promise<number> {
    const { label, batchSize, maxBatchesPerRun, cutoff, pruneBatch } = options;

    if (!cutoff) {
      this.loggerService.debug(
        "[RunRetentionService] Skipping retention category because no cutoff is configured",
        {
          label,
        },
      );
      return 0;
    }

    this.loggerService.debug("[RunRetentionService] Starting retention category", {
      label,
      cutoff: cutoff.toISOString(),
      batchSize,
      maxBatchesPerRun,
    });

    let totalDeleted = 0;

    for (let batchNumber = 1; batchNumber <= maxBatchesPerRun; batchNumber += 1) {
      const deleted = await pruneBatch(cutoff, batchSize);
      totalDeleted += deleted;

      this.loggerService.debug("[RunRetentionService] Completed retention batch", {
        label,
        cutoff: cutoff.toISOString(),
        batchNumber,
        batchSize,
        deleted,
        totalDeleted,
      });

      if (deleted < batchSize) {
        this.loggerService.debug("[RunRetentionService] Completed retention category", {
          label,
          cutoff: cutoff.toISOString(),
          batchCount: batchNumber,
          totalDeleted,
        });
        return totalDeleted;
      }
    }

    this.loggerService.warn(
      "[RunRetentionService] Retention category reached max batches for this pass",
      {
        label,
        cutoff: cutoff.toISOString(),
        batchSize,
        maxBatchesPerRun,
        totalDeleted,
      },
    );

    return totalDeleted;
  }

  private getCutoff(now: Date, path: string): Date | undefined {
    const maxAgeMs = this.configService.getOptionalNumber(path);

    if (maxAgeMs === undefined || maxAgeMs <= 0) {
      return undefined;
    }

    return new Date(now.getTime() - maxAgeMs);
  }

  private getNumber(path: string, defaultValue: number): number {
    const value = this.configService.getOptionalNumber(path);

    if (value === undefined || value <= 0) {
      return defaultValue;
    }

    return value;
  }

  private isEnabled(): boolean {
    return (
      this.configService.getOptionalBoolean(
        "maintenance.tasks.runs.retention.enabled",
      ) ?? true
    );
  }

  private emptyResult(): RunRetentionResult {
    return {
      deletedLeases: 0,
      deletedSnapshots: 0,
      deletedRecoveryProjections: 0,
      prunedToolInvocationProviderRefs: 0,
      deletedEvents: 0,
      deletedRuns: 0,
    };
  }
}