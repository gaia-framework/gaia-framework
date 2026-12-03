import { SubagentDispatchService } from '../../../core/application/services/subagents/SubagentDispatchService.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';

export async function startSubagentDispatchHost(): Promise<WorkerHostHandle> {
  const container = getActiveContainer();
  const dispatch = container.get<SubagentDispatchService>(CoreTypes.SubagentDispatchService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  let inFlight: Promise<void> | undefined;
  let stopped = false;

  const reconcile = () => {
    if (stopped || inFlight) {
      return;
    }

    inFlight = dispatch.dispatchPending().catch(() => {
      logger.warn('[Subagents] Reconciliation will retry.');
    }).finally(() => { inFlight = undefined; });
  };

  reconcile();
  const timer = setInterval(reconcile, 2_000);
  timer.unref();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await inFlight;
    },
  };
}
