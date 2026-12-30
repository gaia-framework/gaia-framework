import type { RunRecoveryCursor } from '../../../domain/models/runs/RunExecutionSnapshot.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import { isApprovalDispatchReady } from '../../../domain/models/runs/RunApproval.js';
import type { RunApprovalRepository } from '../../../domain/ports/repositories/runs/RunApprovalRepository.js';
import { inject, injectable, optional } from "inversify";
import type { VoiceRunGuard } from '../../../domain/ports/services/runs/VoiceRunGuard.js';
import { VoiceContextSuspended } from '../../../domain/errors/VoiceContextSuspended.js';
import type { SubagentRunCoordinator } from '../../../domain/ports/services/runs/SubagentRunCoordinator.js';
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { RunExecutionSnapshotRepository } from "../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunRecoveryService } from "../../../domain/services/runs/RunRecoveryService.js";
import { RunOrchestrator } from "../../../domain/services/runs/RunOrchestrator.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class PersistentRunRecoveryService implements RunRecoveryService {
  private scanCursor?: RunRecoveryCursor;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.RunExecutionSnapshotRepository)
    private readonly runExecutionSnapshotRepository: RunExecutionSnapshotRepository,
    @inject(CoreTypes.RunRepository)
    private readonly runRepository: RunRepository,
    @inject(CoreTypes.RunOrchestrator)
    private readonly runOrchestrator: RunOrchestrator,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.VoiceRunGuard) @optional() private readonly voiceGuard?: VoiceRunGuard,
    @inject(CoreTypes.SubagentRunCoordinator) @optional() private readonly subagents?: SubagentRunCoordinator,
    @inject(CoreTypes.RunApprovalRepository) @optional() private readonly approvals?: RunApprovalRepository,
  ) {}

  private async recoverableApproval(run: Run, asOf: Date): Promise<string | undefined> {
    if (!this.approvals) return;
    const checkpoint = await this.approvals.getActiveCheckpointForRun(run.id);
    if (!checkpoint?.approvalRequestId || (checkpoint.status !== 'approved' && checkpoint.status !== 'rejected')) return;

    const request = await this.approvals.getRequestById(checkpoint.approvalRequestId);
    if (!request || request.runId !== run.id || request.userId !== run.userId
      || request.checkpointId !== checkpoint.id || request.status !== checkpoint.status) return;

    // Give the deciding API the current scan interval to publish the decision
    // and dispatch. Only orphaned decisions need this fallback.
    const interval = this.configService.getOptionalNumber('queues.registry.runs.recovery.intervalMs') ?? 30_000;
    if (request.decidedAt && request.decidedAt.getTime() > asOf.getTime() - interval) return;

    return isApprovalDispatchReady(request, !!run.parentRunId) ? request.id : undefined;
  }

  async recoverStaleRuns(): Promise<number> {
    const batchSize =
      this.configService.getOptionalNumber("queues.registry.runs.recovery.batchSize") ??
      100;
    const asOf = new Date();
    const startedAt = Date.now();

    this.loggerService.debug("[PersistentRunRecoveryService] Scanning for recoverable runs", {
      asOf: asOf.toISOString(),
      batchSize,
    });

    const recoverableRuns = await this.runExecutionSnapshotRepository.listRecoverableRuns(
      asOf,
      batchSize,
      this.scanCursor,
    );
    // Rotate through bounded pages so parked approvals cannot starve newer Runs.
    const lastCandidate = recoverableRuns.at(-1);

    this.scanCursor = recoverableRuns.length === batchSize && lastCandidate
      ? { updatedAt: lastCandidate.run.updatedAt, runId: lastCandidate.run.id }
      : undefined;

    this.metricsService.incrementCounter("run_recovery_scans_total", 1);
    this.metricsService.incrementCounter(
      "run_recovery_candidates_total",
      recoverableRuns.length,
    );

    let recoveredCount = 0;
    let skippedCount = 0;
    const oldestCandidateAgeMs = recoverableRuns.reduce((oldest, candidate) => {
      const candidateAgeMs = Math.max(0, asOf.getTime() - candidate.run.updatedAt.getTime());

      return Math.max(oldest, candidateAgeMs);
    }, 0);

    if (recoverableRuns.length === 0) {
      this.loggerService.debug("[PersistentRunRecoveryService] No recoverable runs found", {
        asOf: asOf.toISOString(),
      });
      this.metricsService.recordHistogram(
        "run_recovery_scan_duration_ms",
        Date.now() - startedAt,
      );

      return 0;
    }

    for (const candidate of recoverableRuns) {
      // The engine owns the checkpoint/journal decision under its processing lease.
      // Queue transport must never decide whether an interrupted prompt is safe to replay.
      const recoveryAgeMs = Math.max(
        0,
        asOf.getTime() - candidate.run.updatedAt.getTime(),
      );

      const latestRun = await this.runRepository.getById(candidate.run.id);

      if (!latestRun) {
        skippedCount += 1;
        this.loggerService.warn("[PersistentRunRecoveryService] Skipping recoverable candidate because run no longer exists", {
          runId: candidate.run.id,
          recoveryAgeMs,
        });
        continue;
      }

      if (["completed", "failed", "cancelled"].includes(latestRun.status)) {
        skippedCount += 1;
        this.loggerService.debug("[PersistentRunRecoveryService] Skipping recoverable candidate because run is already terminal", {
          runId: latestRun.id,
          status: latestRun.status,
          recoveryAgeMs,
        });
        continue;
      }

      if (latestRun.statusDetail === 'queued_subagent') {
        skippedCount += 1;
        continue;
      }

      if (latestRun.statusDetail === 'waiting_for_budget' && !latestRun.cancelRequestedAt) {
        skippedCount += 1;
        continue;
      }

      const deadlineExpired = candidate.input.execution?.durable && candidate.input.execution.deadlineAt
        && new Date(candidate.input.execution.deadlineAt).getTime() <= asOf.getTime();

      if (!deadlineExpired && latestRun.statusDetail === 'waiting_for_subagents' && !latestRun.cancelRequestedAt
        && !await this.subagents?.isReadyToResume(latestRun.id, latestRun.userId)) {
        skippedCount += 1;
        continue;
      }

      if (!deadlineExpired && latestRun.statusDetail === 'waiting_for_voice_context' && !latestRun.cancelRequestedAt && this.voiceGuard) {
        try {
          await this.voiceGuard.assertCurrent(latestRun.id, latestRun.userId);
        }
        catch (error) {
          if (error instanceof VoiceContextSuspended) {
            skippedCount += 1;
            continue;
          }
          // Let normal Run recovery settle cancellations or lost task authority.
        }
      }

      try {
        let approvalRequestId: string | undefined;
        if (!deadlineExpired && !latestRun.cancelRequestedAt && latestRun.status === 'running'
          && (latestRun.statusDetail === 'waiting_for_approval' || latestRun.statusDetail === 'waiting_for_recovery')) {
          if (latestRun.statusDetail === 'waiting_for_approval')
            approvalRequestId = await this.recoverableApproval(latestRun, asOf);
          if (!approvalRequestId) {
            skippedCount += 1;
            continue;
          }
          if (candidate.input.voice) await this.voiceGuard?.assertCurrent(latestRun.id, latestRun.userId);
        }

        // Use the same queue and identity as the API if it races this scan.
        const shouldClearDeferredStatusDetail = latestRun.status === 'queued' && latestRun.statusDetail === 'queued_backpressure';
        const dispatchClass = approvalRequestId || shouldClearDeferredStatusDetail ? 'interactive' : 'recovery';
        const dispatchResult = await this.runOrchestrator.dispatchRun(candidate.input, {
          dispatchClass,
          ...(approvalRequestId && { approvalRequestId }),
          queuedAt: candidate.run.updatedAt,
        });

        if (shouldClearDeferredStatusDetail || dispatchResult.executionId) {
          // Dispatch can finish an inline Run before returning. Never overwrite that
          // newer state with the candidate loaded before dispatch.
          await this.runRepository.recordDispatchState?.(latestRun.id, {
            executionId: dispatchResult.executionId,
            clearDeferredStatus: shouldClearDeferredStatusDetail,
            expectedUpdatedAt: latestRun.updatedAt,
          });
        }

        recoveredCount += 1;
        this.metricsService.incrementCounter("runs_recovered_total", 1, {
          queue_name: dispatchResult.queueName ?? "unknown",
          dispatch_class: dispatchClass,
        });
        this.metricsService.recordHistogram("run_recovery_age_ms", recoveryAgeMs, {
          run_status: latestRun.status,
        });

        this.loggerService.info("[PersistentRunRecoveryService] Re-dispatched recoverable run", {
          runId: latestRun.id,
          status: latestRun.status,
          recoveryAgeMs,
          leaseOwnerId: candidate.leaseOwnerId ?? null,
          leaseExpiresAt: candidate.leaseExpiresAt?.toISOString?.() ?? null,
          executionId: dispatchResult.executionId ?? latestRun.engineExecutionId ?? null,
          queueName: dispatchResult.queueName ?? null,
          dispatchClass: dispatchResult.dispatchClass ?? dispatchClass,
          priority: dispatchResult.priority ?? null,
        });
      } catch (error: any) {
        if (error instanceof VoiceContextSuspended) {
          skippedCount += 1;
          continue;
        }
        this.loggerService.error("[PersistentRunRecoveryService] Failed to re-dispatch recoverable run", {
          runId: latestRun.id,
          recoveryAgeMs,
          error: error?.message || String(error),
        });
      }
    }

    const durationMs = Date.now() - startedAt;

    this.metricsService.recordHistogram("run_recovery_scan_duration_ms", durationMs, {
      batch_size: batchSize,
    });
    this.loggerService.info("[PersistentRunRecoveryService] Recovery scan completed", {
      batchSize,
      recoverableCount: recoverableRuns.length,
      recoveredCount,
      skippedCount,
      oldestCandidateAgeMs,
      durationMs,
    });

    return recoveredCount;
  }
}
