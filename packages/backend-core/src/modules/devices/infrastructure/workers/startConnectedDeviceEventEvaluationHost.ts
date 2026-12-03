import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { resolveGaiaRuntimeProfile } from "../../../../infrastructure/runtime/GaiaRuntimeProfile.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import { ConnectedDeviceEventEvaluationWorkerService } from "../../application/services/ConnectedDeviceEventEvaluationWorkerService.js";
import { DeviceTypes } from "../di/types.js";

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_LEASE_DURATION_MS = 60_000;

export async function startConnectedDeviceEventEvaluationHost(): Promise<WorkerHostHandle> {
  const container = getActiveContainer();
  const worker = container.get<ConnectedDeviceEventEvaluationWorkerService>(
    DeviceTypes.ConnectedDeviceEventEvaluationWorkerService,
  );
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const profile = resolveGaiaRuntimeProfile(config);
  const pollIntervalMs = positiveInteger(
    config.getOptionalNumber("connectedDevices.eventEvaluation.pollIntervalMs"),
    DEFAULT_POLL_INTERVAL_MS,
  );
  const batchSize = positiveInteger(
    config.getOptionalNumber("connectedDevices.eventEvaluation.batchSize"),
    DEFAULT_BATCH_SIZE,
  );
  const leaseDurationMs = positiveInteger(
    config.getOptionalNumber("connectedDevices.eventEvaluation.leaseDurationMs"),
    DEFAULT_LEASE_DURATION_MS,
  );
  let stopped = false;
  let activeCycle: Promise<number> | undefined;
  let activeAbortController: AbortController | undefined;

  const runCycle = async (): Promise<void> => {
    if (stopped || activeCycle) return;
    const abortController = new AbortController();
    activeAbortController = abortController;
    activeCycle = worker.runCycle(
      profile.instanceId,
      batchSize,
      leaseDurationMs,
      abortController.signal,
    );
    try {
      await activeCycle;
    } catch (error) {
      if (!stopped) {
        logger.error(
          "[ConnectedDeviceEventEvaluationWorker] Worker cycle failed",
          { error: error instanceof Error ? error.name : "unknown_error" },
        );
      }
    } finally {
      activeCycle = undefined;
      if (activeAbortController === abortController) {
        activeAbortController = undefined;
      }
    }
  };

  await runCycle();
  const timer = setInterval(() => {
    void runCycle();
  }, pollIntervalMs);

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      activeAbortController?.abort(
        new Error("Connected-device event evaluation host is shutting down"),
      );
      if (activeCycle) await activeCycle.catch(() => undefined);
    },
  };
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}
