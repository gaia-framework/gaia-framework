import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import {
  resolveHostModeFromBullmqDurability,
  type BullmqDerivedWorkerHostMode,
} from '../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js';
import type { WorkerHostHandle } from '../../../../shared/runtime/workers/WorkerHostHandle.js';
import { InsightWorker } from '../../application/InsightWorker.js';

export async function startInsightWorkerHost(
  container: Container,
  mode: BullmqDerivedWorkerHostMode,
): Promise<WorkerHostHandle | null> {
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  if (
    !config.getOptionalBoolean('proactiveIntelligence.enabled') ||
    resolveHostModeFromBullmqDurability(config) !== mode
  )
    return null;
  const worker = container.get(InsightWorker);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const controller = new AbortController();
  let active: Promise<void> | undefined;
  function run() {
    active ??= worker
      .sweep(controller.signal)
      .catch(() => logger.error('[Insights] Reconciliation failed'))
      .finally(() => {
        active = undefined;
      });
  }
  run();
  const timer = setInterval(run, Math.min(10000, worker.config.reconcileIntervalMs));
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      controller.abort();
      await active;
    },
  };
}
