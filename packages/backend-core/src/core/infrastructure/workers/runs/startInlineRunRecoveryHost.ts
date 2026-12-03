import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { RunRecoveryService } from '../../../domain/services/runs/RunRecoveryService.js';
import CoreTypes from '../../di/types.js';
import { getActiveContainer } from '../../../../infrastructure/runtime/runtimeContext.js';
import type { WorkerHostHandle } from '../../../../shared/runtime/workers/WorkerHostHandle.js';

/** Database leases protect standalone durable Runs just as they protect queued Runs. */
export async function startInlineRunRecoveryHost(): Promise<WorkerHostHandle | null> {
  const container = getActiveContainer();
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  const queued = config.getOptionalBoolean('cache.redis.enabled')
    && config.getOptionalString('queues.defaultProvider') === 'bullmq';

  if (queued
    || config.getOptionalBoolean('queues.registry.runs.recovery.enabled') === false) return null;

  const recovery = container.get<RunRecoveryService>(CoreTypes.RunRecoveryService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const interval = config.getOptionalNumber('queues.registry.runs.recovery.intervalMs') ?? 30_000;
  let pending: Promise<void> | undefined;
  let stopped = false;

  const recover = () => {
    if (pending || stopped) return;

    pending = recovery.recoverStaleRuns().then(() => { }).catch(() => {
      logger.warn('[RunRecovery] Standalone recovery scan failed; retrying on the next interval');
    }).finally(() => {
      pending = undefined;
    });
  };

  recover();
  await pending;

  const timer = setInterval(recover, interval);

  timer.unref();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await pending;
    },
  };
}
