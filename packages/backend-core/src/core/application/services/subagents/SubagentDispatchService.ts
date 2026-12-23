import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable, optional } from 'inversify';
import { SubagentProgressService } from './SubagentProgressService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { SubagentDispatchLease, SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunExecutionSnapshotRepository } from '../../../domain/ports/repositories/runs/RunExecutionSnapshotRepository.js';
import type { SubagentRunAdmission } from '../../ports/subagents/SubagentRunAdmission.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import { isTerminalRun, SubagentAppService } from './SubagentAppService.js';
import { AIExecutionFailure } from '../../../domain/errors/AIExecutionFailure.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { SubagentStateError } from '../../../domain/models/subagents/Subagent.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { AgentTeamAppService } from './AgentTeamAppService.js';
import { SubagentPolicyResolver } from '../../policies/subagents/SubagentPolicyResolver.js';

/** Reconciles durable admission/wake-up records through the existing Run orchestrator. */
@injectable()
export class SubagentDispatchService {
  constructor(
    @inject(CoreTypes.SubagentRepository) private readonly workers: SubagentRepository,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.RunExecutionSnapshotRepository) private readonly snapshots: RunExecutionSnapshotRepository,
    @inject(CoreTypes.SubagentRunAdmission) private readonly admission: SubagentRunAdmission,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.SubagentAppService) private readonly subagents: SubagentAppService,
    @inject(CoreTypes.SubagentPolicyResolver) private readonly policy: SubagentPolicyResolver,
    @inject(CoreTypes.SubagentProgressService) @optional() private readonly progress?: SubagentProgressService,
    @inject(CoreTypes.AgentTeamAppService) @optional() private readonly teams?: AgentTeamAppService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  onDispatchRequested(listener: () => void): () => void {
    return this.progress?.onDispatchRequested(listener) ?? (() => {});
  }

  async dispatchPending(): Promise<void> {
    recordTelemetry(() => this.teams?.collectHealth());
    await this.progress?.reconcile();
    if (this.config.getOptionalString('queues.defaultProvider') !== 'bullmq')
      await this.recoverStandaloneDelegatedRuns();
    await this.workers.reconcileTerminalAdmissions(new Date(), 100);
    for (const item of await this.workers.listAdmissionsForClosedParents(50)) {
      await this.admission.cancel(item.runId, item.userId);
      const run = await this.runs.getById(item.runId);
      if (run && isTerminalRun(run)) await this.workers.settleRun(item.userId, item.runId, new Date());
    }

    await this.dispatchAvailable();
    await this.teams?.repair();
  }

  /** Admission and wake hints can skip the slower periodic repair scans. */
  async dispatchAvailable(): Promise<void> {
    const scheduling = this.policy.resolveScheduling();
    for (let count = 0; count < 50; count++) {
      const lease = await this.workers.claimNextDispatch(randomUUID(), new Date(), 60_000, scheduling);
      if (!lease) break;

      await this.dispatchWorker(lease);
    }

    const ready = await this.workers.listReadyWaits(new Date(), 50);

    for (const wait of ready) {
      const parent = await this.runs.getById(wait.parentRunId);

      if (parent?.userId !== wait.userId || isTerminalRun(parent)) {
        await this.workers.clearWait(wait.userId, wait.parentRunId);
        continue;
      }

      const snapshot = await this.snapshots.getByRunId(parent.id);

      if (parent.statusDetail === 'waiting_for_subagents' && snapshot) {
        try {
          await this.admission.dispatch(snapshot.input);
        } catch (error) {
          recordTelemetry(() => this.metrics?.incrementCounter('gaia.subagents.resume_failures', 1));
          throw error;
        }
      } else {
        recordTelemetry(() => this.metrics?.incrementCounter('gaia.subagents.wait_skipped', 1, { reason: snapshot ? 'not_waiting' : 'no_snapshot' }));
      }
    }
  }

  private async recoverStandaloneDelegatedRuns(): Promise<void> {
    const candidates = await this.snapshots.listRecoverableRuns(new Date(), 100, undefined, 'delegated');

    for (const candidate of candidates) {
      if (!candidate.input.subagentCoordination && !candidate.input.subagentBudget)
        continue;

      const run = await this.runs.getById(candidate.run.id);

      if (run?.statusDetail === 'waiting_for_budget' && !run.cancelRequestedAt) continue;

      const deadline = candidate.input.execution?.durable ? candidate.input.execution.deadlineAt : undefined;
      const hasExpiredDeadline = deadline !== undefined && new Date(deadline).getTime() <= Date.now();

      if (!run || isTerminalRun(run) || run.statusDetail === 'queued_subagent'
        || (!run.cancelRequestedAt && !hasExpiredDeadline
          && ['waiting_for_subagents', 'waiting_for_approval', 'waiting_for_voice_context', 'waiting_for_recovery', 'waiting_for_budget'].includes(run.statusDetail ?? '')))
        continue;

      await this.admission.dispatch(candidate.input);
    }
  }

  private async dispatchWorker(lease: SubagentDispatchLease): Promise<void> {
    const subagentId = lease.subagent.id;
    recordTelemetry(() => this.metrics?.incrementCounter('gaia.subagents.dispatch_attempts', 1));

    try {
      const parent = await this.runs.getById(lease.admission.parentRunId ?? lease.subagent.parentRunId);

      if (!parent || isTerminalRun(parent) || parent.cancelRequestedAt) {
        await this.cancelAndSettleTerminalRun(lease);
        return;
      }

      const input = await this.admission.prepare(lease);

      if (!await this.workers.renewDispatch(lease, new Date(), 60_000)) {
        return;
      }

      if (!await this.workers.prepareReadyForDispatch(lease, new Date()))
        return;

      const delay = Date.now() - lease.admission.createdAt?.getTime();
      if (Number.isFinite(delay) && delay >= 0)
        recordTelemetry(() => this.metrics?.recordHistogram('gaia.subagents.admission_to_dispatch', delay / 1000));

      await this.admission.dispatch(input);
      await this.workers.markRunning(lease, new Date());
    } catch (error) {
      if (error instanceof SubagentStateError && error.code === 'parent_closed') {
        await this.cancelAndSettleTerminalRun(lease);
        return;
      }
      if (error instanceof SubagentStateError || (error instanceof AIExecutionFailure && !error.retryable)
        || (error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500 && error.statusCode !== 429)) {
        recordTelemetry(() => this.metrics?.incrementCounter('gaia.subagents.dispatch_failures', 1, { outcome: 'rejected' }));
        await this.admission.reject(lease.admission.runId, error);
        await this.workers.settleRun(lease.subagent.userId, lease.admission.runId, new Date());
        return;
      }
      recordTelemetry(() => this.metrics?.incrementCounter('gaia.subagents.dispatch_failures', 1, { outcome: 'retry' }));
      await this.workers.releaseDispatch(lease, new Date(Date.now() + 5_000), new Date());
      this.logger.warn('[Subagents] Dispatch will be reconciled', { subagentId, runId: lease.admission.runId });
    }
  }

  private async cancelAndSettleTerminalRun(lease: SubagentDispatchLease): Promise<void> {
    await this.admission.cancel(lease.admission.runId, lease.subagent.userId);
    const run = await this.runs.getById(lease.admission.runId);
    // A recovered dispatch may already be executing. Keep its FIFO slot until cancellation finishes.
    if (run && isTerminalRun(run))
      await this.workers.settleRun(lease.subagent.userId, lease.admission.runId, new Date());
  }
}
