import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { resolveGaiaRuntimeProfile } from "../../../../infrastructure/runtime/GaiaRuntimeProfile.js";

export const CONNECTED_DEVICE_HEARTBEAT_INTERVAL_MS = 25_000;
export const CONNECTED_DEVICE_LIVENESS_SWEEP_INTERVAL_MS = 60_000;
export const CONNECTED_DEVICE_OFFLINE_GRACE_MS = 90_000;

const MIN_CONNECTED_DEVICE_SWEEP_INTERVAL_MS = 5_000;
const MIN_CONNECTED_DEVICE_OFFLINE_GRACE_MS = 15_000;
const MIN_OFFLINE_GRACE_HEARTBEAT_MULTIPLIER = 2;

export interface ConnectedDeviceLivenessConfig {
  heartbeatIntervalMs: number;
  sweepIntervalMs: number;
  offlineGraceMs: number;
  leaseDurationMs: number;
}

export interface ConnectedDeviceLivenessHostDependencies {
  getLoggerService(): LoggerService;
  getAppService(): ConnectedDeviceAppService;
  getConfigService(): ConfigService;
  getRuntimeProfile(): ReturnType<typeof resolveGaiaRuntimeProfile>;
  schedule(callback: () => void, intervalMs: number): ReturnType<typeof setInterval>;
  clearSchedule(timer: ReturnType<typeof setInterval>): void;
}

const defaultDependencies: ConnectedDeviceLivenessHostDependencies = {
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getAppService: () => getActiveContainer().get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getRuntimeProfile: () => resolveGaiaRuntimeProfile(
    getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  ),
  schedule: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearSchedule: timer => clearInterval(timer),
};

function normalizePositiveIntegerMs(value: number | undefined, fallback: number, minimum: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.max(Math.floor(value), minimum);
  }

  return Math.max(fallback, minimum);
}

export function resolveConnectedDeviceLivenessConfig(configService: Pick<ConfigService, "getOptionalNumber">): ConnectedDeviceLivenessConfig {
  const heartbeatIntervalMs = normalizePositiveIntegerMs(
    configService.getOptionalNumber("connectedDevices.liveness.heartbeatIntervalMs"),
    CONNECTED_DEVICE_HEARTBEAT_INTERVAL_MS,
    MIN_CONNECTED_DEVICE_SWEEP_INTERVAL_MS,
  );
  const minimumOfflineGraceMs = Math.max(
    MIN_CONNECTED_DEVICE_OFFLINE_GRACE_MS,
    heartbeatIntervalMs * MIN_OFFLINE_GRACE_HEARTBEAT_MULTIPLIER,
  );

  return {
    heartbeatIntervalMs,
    sweepIntervalMs: normalizePositiveIntegerMs(
      configService.getOptionalNumber("connectedDevices.liveness.sweepIntervalMs"),
      CONNECTED_DEVICE_LIVENESS_SWEEP_INTERVAL_MS,
      MIN_CONNECTED_DEVICE_SWEEP_INTERVAL_MS,
    ),
    offlineGraceMs: normalizePositiveIntegerMs(
      configService.getOptionalNumber("connectedDevices.liveness.offlineGraceMs"),
      CONNECTED_DEVICE_OFFLINE_GRACE_MS,
      minimumOfflineGraceMs,
    ),
    leaseDurationMs: normalizePositiveIntegerMs(
      configService.getOptionalNumber("connectedDevices.liveness.leaseDurationMs"),
      120_000,
      MIN_CONNECTED_DEVICE_SWEEP_INTERVAL_MS,
    ),
  };
}

export function createConnectedDeviceLivenessHostStarter(
  dependencies: ConnectedDeviceLivenessHostDependencies = defaultDependencies,
): () => Promise<WorkerHostHandle> {
  return async function startConnectedDeviceLivenessHost(): Promise<WorkerHostHandle> {
    const loggerService = dependencies.getLoggerService();
    const appService = dependencies.getAppService();
    const livenessConfig = resolveConnectedDeviceLivenessConfig(
      dependencies.getConfigService(),
    );
    const runtimeProfile = dependencies.getRuntimeProfile();

    let stopped = false;
    let activeSweep: Promise<void> | null = null;

    const executeSweep = async (): Promise<void> => {
      try {
        const now = new Date();
        const cutoff = new Date(now.getTime() - livenessConfig.offlineGraceMs);
        const markedOffline = await appService.markStaleConnectionsOffline(
          cutoff,
          runtimeProfile.distributed
            ? {
                ownerId: runtimeProfile.instanceId,
                now,
                expiresAt: new Date(now.getTime() + livenessConfig.leaseDurationMs),
              }
            : undefined,
        );
        if (markedOffline > 0) {
          loggerService.info("[ConnectedDevices] Marked stale connected-device sessions offline", {
            markedOffline,
            cutoff: cutoff.toISOString(),
          });
        }
      } catch (error: any) {
        loggerService.error("[ConnectedDevices] Failed to sweep stale connected-device sessions", {
          error: error?.message ?? String(error),
        });
      }
    };

    const sweep = (): Promise<void> => {
      if (stopped) {
        return Promise.resolve();
      }
      if (activeSweep) {
        return activeSweep;
      }

      const currentSweep = executeSweep().finally(() => {
        if (activeSweep === currentSweep) {
          activeSweep = null;
        }
      });
      activeSweep = currentSweep;
      return currentSweep;
    };

    loggerService.info("[ConnectedDevices] Starting connected-device liveness host", {
      heartbeatIntervalMs: livenessConfig.heartbeatIntervalMs,
      sweepIntervalMs: livenessConfig.sweepIntervalMs,
      offlineGraceMs: livenessConfig.offlineGraceMs,
      leaseDurationMs: livenessConfig.leaseDurationMs,
    });

    await sweep();
    const timer = dependencies.schedule(() => {
      void sweep();
    }, livenessConfig.sweepIntervalMs);

    return {
      async stop() {
        stopped = true;
        dependencies.clearSchedule(timer);
        await activeSweep;
        loggerService.info("[ConnectedDevices] Stopped connected-device liveness host");
      },
    };
  };
}

export const startConnectedDeviceLivenessHost =
  createConnectedDeviceLivenessHostStarter();
