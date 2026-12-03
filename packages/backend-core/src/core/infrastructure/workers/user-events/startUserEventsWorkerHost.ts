import { randomUUID } from "node:crypto";
import { initializeMaintenanceWorkerRuntime } from "../../../../infrastructure/bootstrap/bootstrapGaiaBackend.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import CoreTypes from "../../di/types.js";
import { UserEventDeliveryWorkerService } from "../../services/userEvents/UserEventDeliveryWorkerService.js";
import { resolveGaiaRuntimeProfile } from "../../../../infrastructure/runtime/GaiaRuntimeProfile.js";
import { resolveUserEventsDeliveryMode } from '../../../../shared/runtime/user-events/resolveUserEventsDeliveryMode.js';

export { resolveUserEventsDeliveryMode } from '../../../../shared/runtime/user-events/resolveUserEventsDeliveryMode.js';

type UserEventsHostMode = "inline" | "dedicated-worker";

interface UserEventsWorkerHostStartOptions {
  initializeRuntime?: boolean;
  mode?: UserEventsHostMode;
}

export function resolveUserEventsHostMode(configService: ConfigService): UserEventsHostMode {
  return resolveGaiaRuntimeProfile(configService).distributed
    ? "dedicated-worker"
    : "inline";
}

export function createUserEventsWorkerHostStarter() {
  return async function startUserEventsWorkerHost(
    options: UserEventsWorkerHostStartOptions = {},
  ): Promise<WorkerHostHandle | null> {
    if (options.initializeRuntime ?? true) {
      await initializeMaintenanceWorkerRuntime();
    }

    const container = getActiveContainer();
    const configService = container.get<ConfigService>(CoreTypes.ConfigService);
    const loggerService = container.get<LoggerService>(CoreTypes.LoggerService);
    const workerService = container.get<UserEventDeliveryWorkerService>(CoreTypes.UserEventDeliveryWorkerService);
    const deliveryMode = resolveUserEventsDeliveryMode(configService);
    const configuredHostMode = resolveUserEventsHostMode(configService);
    const mode = options.mode ?? configuredHostMode;

    if (deliveryMode !== "durable") {
      loggerService.info("[UserEventDeliveryWorker] Durable user-event delivery is disabled; not starting worker host", {
        deliveryMode,
      });
      return null;
    }

    if (mode === "dedicated-worker" && configuredHostMode !== "dedicated-worker") {
      return null;
    }

    if (mode === "inline" && configuredHostMode !== "inline") {
      return null;
    }

    const ownerId = `user-events-${mode}:${process.pid}:${randomUUID()}`;
    const pollIntervalMs = configService.getOptionalNumber("userEvents.recoveryPollIntervalMs") ?? 750;
    const batchSize = configService.getOptionalNumber("userEvents.recoveryBatchSize") ?? 200;
    const leaseDurationMs = configService.getOptionalNumber(
      "userEvents.claimLeaseDurationMs",
    ) ?? 30_000;
    let stopped = false;
    let running = false;
    let activeCycle: Promise<void> | undefined;

    const runCycle = async (trigger: "startup" | "interval") => {
      if (running || stopped) {
        return;
      }

      running = true;
      activeCycle = (async () => {
        try {
          await workerService.runCycle(ownerId, batchSize, leaseDurationMs);
        } catch (error) {
          loggerService.error("[UserEventDeliveryWorker] Delivery cycle failed", {
            ownerId,
            trigger,
            error: error instanceof Error ? error.name : "UnknownError",
          });
        } finally {
          running = false;
        }
      })();
      try {
        await activeCycle;
      } catch {
        // The cycle records its own sanitized failure.
      }
    };

    await runCycle("startup");
    const timer = setInterval(() => {
      void runCycle("interval");
    }, pollIntervalMs);

    loggerService.info("[UserEventDeliveryWorker] Started user-event worker host", {
      ownerId,
      mode,
      pollIntervalMs,
      batchSize,
    });

    return {
      async stop() {
        stopped = true;
        clearInterval(timer);
        await activeCycle;
      },
    };
  };
}

export const startUserEventsWorkerHost = createUserEventsWorkerHostStarter();
