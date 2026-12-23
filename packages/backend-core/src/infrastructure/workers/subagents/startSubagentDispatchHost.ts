import { SubagentDispatchService } from '../../../core/application/services/subagents/SubagentDispatchService.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';

export async function startSubagentDispatchHost(): Promise<WorkerHostHandle> {
  const container = getActiveContainer();
  const dispatch = container.get<SubagentDispatchService>(CoreTypes.SubagentDispatchService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  return runSubagentDispatchLoop(dispatch, logger);
}

export function runSubagentDispatchLoop(
  dispatch: Pick<SubagentDispatchService, 'dispatchPending' | 'dispatchAvailable' | 'onDispatchRequested'>,
  logger: Pick<LoggerService, 'warn'>,
): WorkerHostHandle {
  let inFlight: Promise<void> | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let requested = false;
  let repair = false;
  let stopped = false;

  const reconcile = () => {
    if (stopped || inFlight) return;
    const fullSweep = repair;
    requested = repair = false;
    inFlight = (fullSweep ? dispatch.dispatchPending() : dispatch.dispatchAvailable()).catch(() => {
      logger.warn('[Subagents] Reconciliation will retry.');
    }).finally(() => {
      inFlight = undefined;
      if (requested || repair) schedule();
    });
  };

  const schedule = () => {
    if (stopped || scheduled || inFlight) return;
    // Coalesce a parallel assignment burst and let the parking worker release its lease.
    scheduled = setTimeout(() => {
      scheduled = undefined;
      reconcile();
    }, 25);
    scheduled.unref();
  };

  const unsubscribe = dispatch.onDispatchRequested(() => {
    requested = true;
    schedule();
  });
  const sweep = () => {
    repair = true;
    if (!scheduled) reconcile();
  };
  sweep();
  const timer = setInterval(sweep, 2_000);
  timer.unref();

  return {
    async stop() {
      stopped = true;
      unsubscribe();
      if (scheduled) clearTimeout(scheduled);
      clearInterval(timer);
      await inFlight;
    },
  };
}
