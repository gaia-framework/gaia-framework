import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { RunRecoveryProjectionRepository } from '../../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { RunEventTimingTracker } from '../../../../domain/services/runs/RunEventTimingTracker.js';
import { RunRecoveryProjectionService } from '../../../../domain/services/runs/RunRecoveryProjectionService.js';
import { Run } from '../../../../domain/models/runs/Run.js';
import { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { RunRecoverySnapshot } from '../../../../domain/models/runs/RunRecoverySnapshot.js';
import CoreTypes from '../../../di/types.js';
import {
  buildRunRecoveryProjectionFromSnapshot,
  createBaseRunRecoveryProjection,
  foldRunRecoveryProjection,
} from '../../../../domain/services/runs/RunRecoveryProjectionSupport.js';

@injectable()
export class RunRecoveryProjectionServiceImpl implements RunRecoveryProjectionService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunEventTimingTracker)
    private readonly runEventTimingTracker: RunEventTimingTracker,
    @inject(CoreTypes.RunRecoveryProjectionRepository)
    private readonly runRecoveryProjectionRepository: RunRecoveryProjectionRepository,
  ) {}

  async applyEvent(run: Run, event: RunEvent): Promise<void> {
    if (!this.isEnabled()) {
      return;
    }

    try {
      const readStartedAt = Date.now();
      const currentProjection = await this.runRecoveryProjectionRepository.getByRunId(run.id);
      this.recordProjectionStepDuration(
        'run_recovery_projection_repository_read_ms',
        readStartedAt,
        {
          stage: 'event',
          event_type: event.type,
          result: currentProjection ? 'hit' : 'miss',
        },
      );

      if (!currentProjection) {
        if (event.sequence !== 1) {
          this.recordProjectionGap(run.id, event.sequence, 0, 'projection_missing');
          return;
        }

        const foldStartedAt = Date.now();
        const nextProjection = foldRunRecoveryProjection(
          createBaseRunRecoveryProjection(run),
          run,
          event,
        );
        this.recordProjectionStepDuration(
          'run_recovery_projection_fold_ms',
          foldStartedAt,
          {
            stage: 'event',
            event_type: event.type,
            source: 'create',
          },
        );
        const writeStartedAt = Date.now();
        const applied = await this.runRecoveryProjectionRepository.saveIfSequenceAdvances(nextProjection);
        this.recordProjectionStepDuration(
          'run_recovery_projection_write_ms',
          writeStartedAt,
          {
            stage: 'event',
            event_type: event.type,
            outcome: applied ? 'applied' : 'skipped',
          },
        );
        if (applied) {
          this.recordProjectionLag(run, event);
        } else {
          this.recordProjectionUpsertConflict('event', event.type, 'create_race');
        }
        return;
      }

      if (event.sequence <= currentProjection.latestSequence) {
        return;
      }

      if (event.sequence !== currentProjection.latestSequence + 1) {
        this.recordProjectionGap(
          run.id,
          event.sequence,
          currentProjection.latestSequence,
          'sequence_gap',
        );
        return;
      }

      const foldStartedAt = Date.now();
      const nextProjection = foldRunRecoveryProjection(currentProjection, run, event);
      this.recordProjectionStepDuration(
        'run_recovery_projection_fold_ms',
        foldStartedAt,
        {
          stage: 'event',
          event_type: event.type,
          source: 'update',
        },
      );
      const writeStartedAt = Date.now();
      const applied = await this.runRecoveryProjectionRepository.saveIfSequenceAdvances(nextProjection);
      this.recordProjectionStepDuration(
        'run_recovery_projection_write_ms',
        writeStartedAt,
        {
          stage: 'event',
          event_type: event.type,
          outcome: applied ? 'applied' : 'skipped',
        },
      );
      if (applied) {
        this.recordProjectionLag(run, event);
      } else {
        this.recordProjectionUpsertConflict('event', event.type, 'sequence_race');
      }
    } catch (error: any) {
      this.loggerService.warn('[RunRecoveryProjectionService] Failed to apply recovery projection event', {
        runId: run.id,
        sequence: event.sequence,
        type: event.type,
        error: error?.message || String(error),
      });
      this.metricsService.incrementCounter('run_recovery_projection_write_failures_total', 1, {
        stage: 'event',
        type: event.type,
      });
    }
  }

  async refreshFromSnapshot(run: Run, snapshot: RunRecoverySnapshot): Promise<void> {
    if (!this.isEnabled()) {
      return;
    }

    try {
      const foldStartedAt = Date.now();
      const nextProjection = buildRunRecoveryProjectionFromSnapshot(run, snapshot);
      this.recordProjectionStepDuration(
        'run_recovery_projection_fold_ms',
        foldStartedAt,
        {
          stage: 'refresh',
          source: 'snapshot',
        },
      );
      const writeStartedAt = Date.now();
      const refreshed = await this.runRecoveryProjectionRepository.saveIfSequenceIsCurrentOrNewer(
        nextProjection,
      );
      this.recordProjectionStepDuration(
        'run_recovery_projection_write_ms',
        writeStartedAt,
        {
          stage: 'refresh',
          outcome: refreshed ? 'applied' : 'skipped',
        },
      );

      this.metricsService.incrementCounter('run_recovery_projection_refresh_total', 1, {
        outcome: refreshed ? 'applied' : 'skipped',
      });

      if (!refreshed) {
        this.recordProjectionUpsertConflict('refresh', undefined, 'newer_projection_exists');
      }
    } catch (error: any) {
      this.loggerService.warn('[RunRecoveryProjectionService] Failed to refresh recovery projection from replayed snapshot', {
        runId: run.id,
        latestSequence: snapshot.latestSequence,
        error: error?.message || String(error),
      });
      this.metricsService.incrementCounter('run_recovery_projection_write_failures_total', 1, {
        stage: 'refresh',
      });
    }
  }

  private isEnabled(): boolean {
    return (
      this.configService.getOptionalBoolean('queues.registry.runs.recovery.projection.enabled') ??
      true
    );
  }

  private recordProjectionGap(
    runId: string,
    incomingSequence: number,
    storedSequence: number,
    reason: string,
  ): void {
    this.loggerService.warn('[RunRecoveryProjectionService] Skipping recovery projection update because the projection is missing events', {
      runId,
      incomingSequence,
      storedSequence,
      reason,
    });
    this.metricsService.incrementCounter('run_recovery_projection_gaps_total', 1, {
      reason,
    });
  }

  private recordProjectionUpsertConflict(
    stage: 'event' | 'refresh',
    eventType?: string,
    reason?: string,
  ): void {
    this.metricsService.incrementCounter('run_recovery_projection_upsert_conflicts_total', 1, {
      stage,
      ...(eventType ? { type: eventType } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  private recordProjectionStepDuration(
    metricName:
      | 'run_recovery_projection_repository_read_ms'
      | 'run_recovery_projection_fold_ms'
      | 'run_recovery_projection_write_ms',
    startedAt: number,
    attributes: Record<string, string>,
  ): void {
    this.metricsService.recordHistogram(metricName, Math.max(0, Date.now() - startedAt), attributes);
  }

  private recordProjectionLag(run: Run, event: RunEvent): void {
    const appendCompletedAt = this.runEventTimingTracker.getAppendCompletedAt(run.id, event.sequence);
    if (appendCompletedAt === undefined) {
      return;
    }

    this.metricsService.recordHistogram(
      'run_event_append_to_projection_ms',
      Math.max(0, Date.now() - appendCompletedAt),
      {
        event_type: event.type,
        engine_type: run.engineType,
        projection_mode: 'incremental',
      },
    );
  }
}