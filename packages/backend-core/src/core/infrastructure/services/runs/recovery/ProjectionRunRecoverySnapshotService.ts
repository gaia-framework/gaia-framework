import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { RunRecoverySnapshotService } from '../../../../domain/services/runs/RunRecoverySnapshotService.js';
import { Run } from '../../../../domain/models/runs/Run.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { RunRecoverySnapshot } from '../../../../domain/models/runs/RunRecoverySnapshot.js';
import { RunRecoveryProjectionRepository } from '../../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { RunRecoveryProjectionService } from '../../../../domain/services/runs/RunRecoveryProjectionService.js';
import CoreTypes from '../../../di/types.js';
import {
  buildRunRecoverySnapshotFromProjection,
  createMinimalRunRecoverySnapshot,
  isProjectionFreshForRun,
} from '../../../../domain/services/runs/RunRecoveryProjectionSupport.js';
import { EventSourcedRunRecoverySnapshotService } from './EventSourcedRunRecoverySnapshotService.js';

@injectable()
export class ProjectionRunRecoverySnapshotService implements RunRecoverySnapshotService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunEventRepository)
    private readonly runEventRepository: RunEventRepository,
    @inject(CoreTypes.RunRecoveryProjectionRepository)
    private readonly runRecoveryProjectionRepository: RunRecoveryProjectionRepository,
    @inject(CoreTypes.RunRecoveryProjectionService)
    private readonly runRecoveryProjectionService: RunRecoveryProjectionService,
    @inject(CoreTypes.EventSourcedRunRecoverySnapshotService)
    private readonly replaySnapshotService: EventSourcedRunRecoverySnapshotService,
  ) {}

  async getSnapshot(run: Run): Promise<RunRecoverySnapshot> {
    const startedAt = Date.now();

    if (!this.isProjectionEnabled()) {
      return this.replayWithFallback(run, startedAt, 'projection_disabled');
    }

    // An older active projection may already have advanced past a late lower event.
    // Rebuild active recovery from durable history; terminal projections outlive pruning.
    if (run.status === 'queued' || run.status === 'running') {
      return this.replayWithFallback(run, startedAt, 'active_run');
    }

    try {
      const projection = await this.runRecoveryProjectionRepository.getByRunId(run.id);

      if (!projection) {
        return this.replayWithFallback(run, startedAt, 'projection_missing');
      }

      const laterEvents = await this.runEventRepository.list(run.id, projection.latestSequence);

      if (laterEvents.length === 0 && isProjectionFreshForRun(projection, run)) {
        const retainedEvents = await this.runEventRepository.list(run.id);

        if (retainedEvents.length >= projection.latestSequence && retainedEvents.length > 0
          && retainedEvents.every((event, index) => event.sequence === index + 1)) {
          return this.replayWithFallback(run, startedAt, 'terminal_history_retained', retainedEvents);
        }

        this.metricsService.incrementCounter('run_recovery_projection_hits_total', 1, {
          status: run.status,
        });
        this.metricsService.recordHistogram('run_recovery_snapshot_duration_ms', Date.now() - startedAt, {
          source: 'projection',
        });

        return buildRunRecoverySnapshotFromProjection(projection);
      }

      const reason = laterEvents.length > 0 ? 'events_behind' : 'run_state_mismatch';

      return this.replayWithFallback(run, startedAt, reason);
    } catch (error: any) {
      this.loggerService.warn('[ProjectionRunRecoverySnapshotService] Recovery projection read failed; falling back to replay', {
        runId: run.id,
        error: error?.message || String(error),
      });

      return this.replayWithFallback(run, startedAt, 'projection_read_error');
    }
  }

  private async replayWithFallback(
    run: Run,
    startedAt: number,
    reason: string,
    retainedEvents?: readonly RunEvent[],
  ): Promise<RunRecoverySnapshot> {
    const replayStartedAt = Date.now();

    try {
      const { snapshot, hasSequenceGaps } = await this.replaySnapshotService.getReplayResult(run, retainedEvents);

      this.metricsService.incrementCounter('run_recovery_projection_fallbacks_total', 1, {
        reason,
      });
      this.metricsService.recordHistogram('run_recovery_replay_duration_ms', Date.now() - replayStartedAt, {
        reason,
      });
      this.metricsService.recordHistogram('run_recovery_snapshot_duration_ms', Date.now() - startedAt, {
        source: 'replay',
        reason,
      });

      if (!hasSequenceGaps && this.shouldRefreshProjectionOnReplay()) {
        await this.runRecoveryProjectionService.refreshFromSnapshot(run, snapshot);
      }

      return snapshot;
    } catch (error: any) {
      this.loggerService.error('[ProjectionRunRecoverySnapshotService] Failed to rebuild recovery snapshot from durable run events', {
        runId: run.id,
        reason,
        error: error?.message || String(error),
      });
      this.metricsService.incrementCounter('run_recovery_replay_failures_total', 1, {
        reason,
      });
      this.metricsService.recordHistogram('run_recovery_snapshot_duration_ms', Date.now() - startedAt, {
        source: 'minimal',
        reason,
      });

      return createMinimalRunRecoverySnapshot(run);
    }
  }

  private isProjectionEnabled(): boolean {
    return (
      this.configService.getOptionalBoolean('queues.registry.runs.recovery.projection.enabled') ??
      true
    );
  }

  private shouldRefreshProjectionOnReplay(): boolean {
    return (
      this.configService.getOptionalBoolean(
        'queues.registry.runs.recovery.projection.refreshOnStaleRead',
      ) ?? true
    );
  }
}
