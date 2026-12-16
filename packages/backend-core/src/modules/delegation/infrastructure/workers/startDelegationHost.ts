import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import {
  resolveHostModeFromBullmqDurability,
  type BullmqDerivedWorkerHostMode,
} from '../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js';
import type { WorkerHostHandle } from '../../../../shared/runtime/workers/WorkerHostHandle.js';
import { ContextStore } from '../persistence/ContextStore.js';
import { DelegationService } from '../../application/DelegationService.js';

export async function startDelegationHost(
  container: Container,
  mode: BullmqDerivedWorkerHostMode,
): Promise<WorkerHostHandle | null> {
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  if (
    (config.getOptionalString('delegation.mode') ?? 'off') === 'off' ||
    resolveHostModeFromBullmqDurability(config) !== mode
  )
    return null;
  const worker = container.get(DelegationService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const controller = new AbortController();
  let active: Promise<void> | undefined;
  function run() {
    active ??= worker
      .sweep(controller.signal)
      .finally(() => container.get(ContextStore).purge(Date.now()))
      .catch(() => logger.error('[Delegation] Reconciliation failed'))
      .finally(() => {
        active = undefined;
      });
  }
  run();
  const timer = setInterval(run, 5000);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      controller.abort();
      await active;
    },
  };
}
