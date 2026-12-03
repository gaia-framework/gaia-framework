import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { RedisMaintenanceTaskLock } from "../../../../infrastructure/workers/maintenance/RedisMaintenanceTaskLock.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import { resolveGaiaRuntimeProfile } from "../../../../infrastructure/runtime/GaiaRuntimeProfile.js";
import type { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import type { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import type { RealtimeMediaAppService } from "../../application/services/RealtimeMediaAppService.js";
import { RealtimeMediaTypes } from "../di/types.js";

export interface RealtimeMediaWorkerDependencies {
  getConfig(): ConfigService;
  getLogger(): LoggerService;
  getService(): RealtimeMediaAppService;
  getRedisClientManager?(): RedisClientManager | undefined;
  getMetrics?(): MetricsService | undefined;
  schedule(callback: () => void, intervalMs: number): ReturnType<typeof setInterval>;
  clear(timer: ReturnType<typeof setInterval>): void;
}

const defaults: RealtimeMediaWorkerDependencies = {
  getConfig: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLogger: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getService: () => getActiveContainer().get<RealtimeMediaAppService>(RealtimeMediaTypes.AppService),
  getRedisClientManager: () => getActiveContainer().isBound(CoreTypes.RedisClientManager)
    ? getActiveContainer().get<RedisClientManager>(CoreTypes.RedisClientManager)
    : undefined,
  getMetrics: () => getActiveContainer().isBound(CoreTypes.MetricsService)
    ? getActiveContainer().get<MetricsService>(CoreTypes.MetricsService)
    : undefined,
  schedule: (callback, intervalMs) => setInterval(callback, intervalMs),
  clear: timer => clearInterval(timer),
};

export function createRealtimeMediaWorkerHostStarter(dependencies: RealtimeMediaWorkerDependencies = defaults) {
  return async (): Promise<WorkerHostHandle | null> => {
    if (!(dependencies.getConfig().getOptionalBoolean("realtimeMedia.enabled") ?? false)) return null;
    const service = dependencies.getService();
    const logger = dependencies.getLogger();
    const config = dependencies.getConfig();
    const lockEnabled = config.getOptionalBoolean("maintenance.lock.enabled") ?? true;
    const redisClientManager = dependencies.getRedisClientManager?.();
    const redisLock = lockEnabled && redisClientManager?.isConnected()
      ? new RedisMaintenanceTaskLock(
          redisClientManager.getClient(),
          `${config.getOptionalString("maintenance.lock.keyPrefix") ?? "gaia:maintenance:lock"}:realtime-media`,
          config.getOptionalNumber("maintenance.lock.ttlMs") ?? 1_800_000,
          logger,
          dependencies.getMetrics?.(),
        )
      : undefined;
    if (resolveGaiaRuntimeProfile(config).distributed && !redisLock) {
      throw new Error("Distributed realtime-media maintenance requires an active Redis-backed lock");
    }
    const runSweep = async (name: string, action: () => Promise<void>): Promise<void> => {
      if (!redisLock) {
        await action();
        return;
      }
      await redisLock.runWithLock(name, async () => action());
    };
    let leaseMaintenance: Promise<void> | undefined;
    let backgroundMaintenance: Promise<void> | undefined;
    let stopped = false;
    const sweepLeases = () => {
      if (stopped || leaseMaintenance) return;
      leaseMaintenance = runSweep("session-leases", async () => {
        const result = await service.maintainSessionLeases();
        if (result.renewed || result.expired) logger.debug("Realtime media lease maintenance completed", result);
      }).catch(error => {
        logger.warn("Realtime media lease maintenance was deferred", { category: error instanceof Error ? error.name : "UnknownError" });
      }).finally(() => { leaseMaintenance = undefined; });
    };
    const sweepBackground = () => {
      if (stopped || backgroundMaintenance) return;
      backgroundMaintenance = runSweep("background", async () => {
        const result = await service.maintainBackgroundWork();
        if (result.recordingsExpired || result.finalized || result.providerCleanups || result.analyses.started || result.analyses.completed || result.analyses.failed) {
          logger.debug("Realtime media background maintenance completed", result);
        }
      }).catch(error => {
        logger.warn("Realtime media background maintenance was deferred", { category: error instanceof Error ? error.name : "UnknownError" });
      }).finally(() => { backgroundMaintenance = undefined; });
    };
    const sweep = () => {
      sweepLeases();
      sweepBackground();
    };
    sweep();
    const leaseSeconds = config.getOptionalNumber("realtimeMedia.sessionLeaseSeconds") ?? 60;
    const intervalMs = Math.max(1_000, Math.min(10_000, Math.floor(leaseSeconds * 250)));
    const timer = dependencies.schedule(sweep, intervalMs);
    return {
      async stop() {
        stopped = true;
        dependencies.clear(timer);
        await Promise.all([leaseMaintenance, backgroundMaintenance]);
      },
    };
  };
}

export const startRealtimeMediaWorkerHost = createRealtimeMediaWorkerHostStarter();
