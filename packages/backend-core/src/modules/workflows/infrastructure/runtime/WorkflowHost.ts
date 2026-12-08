import type { ConfigService } from '@gaia-framework/config';
import type { Container } from 'inversify';
import type { Knex } from 'knex';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { ScheduledTaskWakeupScheduler } from '../../../../core/domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import {
  resolveHostModeFromBullmqDurability,
  type BullmqDerivedWorkerHostMode,
} from '../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js';
import { WorkflowStepExecutor } from '../../application/WorkflowStepExecutor.js';
import { TemporalProjectionActivities } from '../../application/TemporalProjectionActivities.js';
import { WorkflowBindingService } from '../triggers/WorkflowBindingService.js';
import { KnexWorkflowRepository } from '../persistence/KnexWorkflowRepository.js';
import { readWorkflowProfiles, type TemporalProfile } from './WorkflowProfiles.js';
import type { TemporalHost } from '../temporal/TemporalHost.js';
import { WorkflowRuntimeMetrics } from './WorkflowRuntimeMetrics.js';

export const workflowWakeups = Symbol.for('WorkflowWakeups');

class RemoteHost {
  private host?: TemporalHost;
  private nextAttempt = 0;
  private active?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly profile: TemporalProfile,
    private readonly deploymentId: string,
    private readonly db: Knex,
    private readonly activities: TemporalProjectionActivities,
    private readonly logger: LoggerService,
    private readonly metrics?: WorkflowRuntimeMetrics,
  ) {}

  reconcile(): void {
    if (this.stopped || this.active || Date.now() < this.nextAttempt) return;
    this.active = this.process()
      .catch(async (error) => {
        this.metrics?.availability(this.profile.id, false);
        this.nextAttempt = Date.now() + 15_000;
        this.logger.warn('Workflow runtime unavailable', {
          profile: this.profile.id,
          category: error instanceof Error ? error.name : 'unknown',
        });
        await this.host?.stop();
        this.host = undefined;
      })
      .finally(() => {
        this.active = undefined;
      });
  }

  private async process() {
    if (!this.host) {
      const { connectTemporalHost } = await import('../temporal/TemporalHost.js');
      this.host = await connectTemporalHost(this.profile, this.deploymentId, this.db, this.activities, this.logger);
    }
    await this.host.reconcile();
    this.metrics?.availability(this.profile.id, true);
  }

  async stop() {
    this.stopped = true;
    await this.active;
    await this.host?.stop();
  }
}

export async function startWorkflowHost(container: Container, mode: BullmqDerivedWorkerHostMode) {
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  if (config.getOptionalBoolean('workflows.enabled') === false || resolveHostModeFromBullmqDurability(config) !== mode)
    return null;
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const profiles = readWorkflowProfiles(config, 'connection');
  const metrics = config.getOptionalBoolean('logging.providers.otel.enabled')
    ? new WorkflowRuntimeMetrics(
        container.get(CoreTypes.KnexClient),
        container.get(CoreTypes.MetricsService),
        Object.keys(profiles.profiles),
      )
    : undefined;
  const worker = container.get(WorkflowStepExecutor);
  const bindings = container.get(WorkflowBindingService);
  const wake = container.get<ScheduledTaskWakeupScheduler>(workflowWakeups);
  const remotes = profiles.temporal.map(
    (profile) =>
      new RemoteHost(
        profile,
        profile.deploymentId ?? profiles.deploymentIds[profile.id],
        container.get(CoreTypes.KnexClient),
        container.get(TemporalProjectionActivities),
        logger,
        metrics,
      ),
  );
  let active: Promise<void> | undefined;
  let stopped = false;
  let nextRetentionCheck = 0;

  async function process() {
    for (const remote of remotes) remote.reconcile();
    await bindings.sweep();
    for (let count = 0; !stopped && count < 32; count++) {
      if (!(await worker.advanceNextNative())) break;
    }
    metrics?.availability('native', true);
    if (!stopped && Date.now() >= nextRetentionCheck) {
      nextRetentionCheck = Date.now() + 60_000;
      const days = config.getOptionalNumber('workflows.historyRetentionDays') ?? 90;
      const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
      await container.get(KnexWorkflowRepository).pruneHistory(cutoff, 50);
      await bindings.pruneProviderEvidence(cutoff);
      await metrics?.sample(Date.now());
    }
  }
  function sweep(): Promise<void> {
    if (stopped) return Promise.resolve();
    active ??= process()
      .catch((error) => {
        metrics?.availability('native', false);
        logger.error('Workflow SQL recovery failed', { category: error instanceof Error ? error.name : 'unknown' });
      })
      .finally(() => {
        active = undefined;
      });
    return active;
  }

  await wake.start(sweep);
  void sweep();
  const timer = setInterval(
    () => {
      void sweep();
    },
    config.getOptionalNumber('workflows.pollIntervalMs') ?? 1500,
  );
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await active;
      await Promise.all([wake.stop(), ...remotes.map((remote) => remote.stop())]);
    },
  };
}
