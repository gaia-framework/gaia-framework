import { randomUUID } from 'node:crypto';
import { MetricsService, MetricAttributes } from "../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunExecutionControl } from "../../../domain/services/runs/RunEngine.js";
import { RunProcessingLeaseService } from "../../../domain/services/runs/RunProcessingLeaseService.js";

interface ExecuteWithRunProcessingLeaseInput {
  runId: string;
  ownerId: string;
  loggerService: LoggerService;
  metricsService?: MetricsService;
  runProcessingLeaseService: RunProcessingLeaseService;
  work: (executionControl: RunExecutionControl) => Promise<void>;
  source: string;
  metricAttributes?: MetricAttributes;
}

export async function executeWithRunProcessingLease(
  input: ExecuteWithRunProcessingLeaseInput,
): Promise<boolean> {
  const {
    runId,
    ownerId: workerId,
    loggerService,
    metricsService,
    runProcessingLeaseService,
    work,
    source,
    metricAttributes,
  } = input;

  // Each acquisition has a distinct identity, even when the same worker retries this Run.
  const ownerId = `${workerId}:${randomUUID()}`;
  const acquired = await runProcessingLeaseService.tryAcquire(runId, ownerId);

  if (!acquired) {
    metricsService?.incrementCounter("run_lease_acquire_failed_total", 1, {
      source,
      ...(metricAttributes ?? {}),
    });
    loggerService.warn(`[${source}] Skipping run because an active processing lease already exists`, {
      runId,
      ownerId,
    });

    return false;
  }

  const leaseDurationMs = runProcessingLeaseService.getLeaseDurationMs();
  const heartbeatIntervalMs = Math.max(Math.floor(leaseDurationMs / 3), 1_000);
  let heartbeat: NodeJS.Timeout | undefined;
  let stopReason: string | null = null;
  const leaseAbortController = new AbortController();

  const executionControl: RunExecutionControl = {
    ...(runProcessingLeaseService.durable ? { leaseOwnerId: ownerId } : {}),
    ownerId,
    abortSignal: leaseAbortController.signal,
    shouldContinue: () => stopReason === null,
    getStopReason: () => stopReason,
  };

  try {
    heartbeat = setInterval(() => {
      // A worker blocked in non-abortable work must not renew a lost lease.
      if (leaseAbortController.signal.aborted) return;
      void runProcessingLeaseService
        .renew(runId, ownerId)
        .then((renewed) => {
          if (!renewed) {
            stopReason = "lease_lost";
            leaseAbortController.abort('lease_lost');
            metricsService?.incrementCounter("run_lease_lost_total", 1, {
              source,
              ...(metricAttributes ?? {}),
            });
            loggerService.warn(`[${source}] Failed to renew run processing lease`, {
              runId,
              ownerId,
            });
          }
        })
        .catch((error: any) => {
          stopReason = "lease_lost";
          leaseAbortController.abort('lease_lost');
          metricsService?.incrementCounter("run_lease_lost_total", 1, {
            source,
            ...(metricAttributes ?? {}),
          });
          loggerService.error(`[${source}] Error renewing run processing lease`, {
            runId,
            ownerId,
            error: error?.message || String(error),
          });
        });
    }, heartbeatIntervalMs);

    await work(executionControl);

    return true;
  } finally {
    if (heartbeat) {
      clearInterval(heartbeat);
    }

    try {
      await runProcessingLeaseService.release(runId, ownerId);
    } catch (error: any) {
      loggerService.error(`[${source}] Error releasing run processing lease`, {
        runId,
        ownerId,
        error: error?.message || String(error),
      });
    }
  }
}
