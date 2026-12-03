import { randomUUID } from "node:crypto";
import { initializeMaintenanceWorkerRuntime } from "../../../../infrastructure/bootstrap/bootstrapGaiaBackend.js";
import { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import {
  getBullmqWorkerRuntimeOptions,
  resolveHostModeFromBullmqDurability,
} from "../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import { ConfigService } from "@gaia-framework/config";
import { ScheduledTaskWakeupService } from "../../../application/services/tasks/ScheduledTaskWakeupService.js";
import { ScheduledTaskWorkerService } from "../../../application/services/tasks/ScheduledTaskWorkerService.js";
import { ScheduledTaskWakeupScheduler } from "../../../domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";

type SchedulerHostMode = "inline" | "dedicated-worker";

interface SchedulerWorkerHostStartOptions {
  initializeRuntime?: boolean;
  mode?: SchedulerHostMode;
}

export interface SchedulerWorkerHostDependencies {
  initializeRuntime: () => Promise<void>;
  getConfigService: () => ConfigService;
  getLoggerService: () => LoggerService;
  getWorkerService: () => ScheduledTaskWorkerService;
  getWakeupService: () => ScheduledTaskWakeupService;
  getWakeupScheduler: () => ScheduledTaskWakeupScheduler;
}

export function resolveSchedulerHostMode(
  configService: ConfigService,
): SchedulerHostMode {
  return resolveHostModeFromBullmqDurability(configService);
}

const defaultSchedulerWorkerHostDependencies: SchedulerWorkerHostDependencies = {
  initializeRuntime: async () => {
    await initializeMaintenanceWorkerRuntime();
  },
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getWorkerService: () => getActiveContainer().get<ScheduledTaskWorkerService>(CoreTypes.ScheduledTaskWorkerService),
  getWakeupService: () => getActiveContainer().get<ScheduledTaskWakeupService>(CoreTypes.ScheduledTaskWakeupService),
  getWakeupScheduler: () => getActiveContainer().get<ScheduledTaskWakeupScheduler>(CoreTypes.ScheduledTaskWakeupScheduler),
};

export function createSchedulerWorkerHostStarter(
  dependencies: SchedulerWorkerHostDependencies = defaultSchedulerWorkerHostDependencies,
) {
  return async function startSchedulerWorkerHostInternal(
    options: SchedulerWorkerHostStartOptions = {},
  ): Promise<WorkerHostHandle | null> {
    if (options.initializeRuntime ?? true) {
      await dependencies.initializeRuntime();
    }

    const configService = dependencies.getConfigService();
    const loggerService = dependencies.getLoggerService();
    const workerService = dependencies.getWorkerService();
    const wakeupService = dependencies.getWakeupService();
    const wakeupScheduler = dependencies.getWakeupScheduler();
    const runtimeOptions = getBullmqWorkerRuntimeOptions(configService);
    const mode = options.mode ?? "dedicated-worker";
    const hostMode = resolveSchedulerHostMode(configService);
    const dedicatedWorkerMode = hostMode === "dedicated-worker";

    if (!(configService.getOptionalBoolean("scheduledTasks.enabled") ?? true)) {
      loggerService.info("[ScheduledTaskWorker] Scheduled task worker is disabled by configuration. Exiting.");
      return null;
    }

    if (mode === "dedicated-worker" && !dedicatedWorkerMode) {
      loggerService.info(
        "[ScheduledTaskWorker] Not starting dedicated scheduler worker because BullMQ durable mode is disabled; the API process will host the inline scheduler.",
        {
          queueProvider: runtimeOptions.queueProvider,
          redisEnabled: runtimeOptions.redisEnabled,
          hostMode,
        },
      );
      return null;
    }

    if (mode === "inline" && dedicatedWorkerMode) {
      loggerService.info(
        "[ScheduledTaskWorker] Not starting inline scheduler host because BullMQ durable mode is enabled; use the dedicated scheduler worker process instead.",
        {
          queueProvider: runtimeOptions.queueProvider,
          redisEnabled: runtimeOptions.redisEnabled,
          hostMode,
        },
      );
      return null;
    }

    const ownerPrefix = mode === "inline" ? "scheduled-task-inline" : "scheduled-task-worker";
    const ownerId = `${ownerPrefix}:${process.pid}:${randomUUID()}`;
    const intervalMs = configService.getOptionalNumber("scheduledTasks.pollIntervalMs") ?? 15_000;
    const leaseDurationMs = configService.getOptionalNumber("scheduledTasks.leaseDurationMs") ?? 60_000;
    let inFlight = false;
    let activeCycle: Promise<void> | null = null;
    const shutdownController = new AbortController();
    let consecutiveFailureCount = 0;
    let degradedSince: Date | null = null;

    const runCycle = async (trigger: "startup" | "interval" | "wakeup") => {
      if (inFlight) {
        loggerService.warn("[ScheduledTaskWorker] Skipping cycle because a previous cycle is still running", {
          trigger,
          ownerId,
        });
        return;
      }

      inFlight = true;
      try {
        loggerService.debug("[ScheduledTaskWorker] Starting scheduled task cycle", {
          trigger,
          ownerId,
          mode,
        });
        activeCycle = workerService.runCycle(ownerId, new Date(), shutdownController.signal);
        await activeCycle;

        if (consecutiveFailureCount > 0 && degradedSince) {
          const recoveredAt = new Date();
          loggerService.info("[ScheduledTaskWorker] Scheduled task polling recovered", {
            trigger,
            ownerId,
            mode,
            consecutiveFailureCount,
            degradedSince: degradedSince.toISOString(),
            recoveredAt: recoveredAt.toISOString(),
            recoveryDurationMs: recoveredAt.getTime() - degradedSince.getTime(),
          });
          consecutiveFailureCount = 0;
          degradedSince = null;
        }
      } catch (error: any) {
        const failedAt = new Date();
        degradedSince ??= failedAt;
        consecutiveFailureCount += 1;

        loggerService.error("[ScheduledTaskWorker] Scheduled task cycle failed", {
          trigger,
          ownerId,
          mode,
          category: error instanceof Error ? error.name : "unknown_error",
          consecutiveFailureCount,
          degradedSince: degradedSince.toISOString(),
          failedAt: failedAt.toISOString(),
        });
      } finally {
        loggerService.debug("[ScheduledTaskWorker] Finished scheduled task cycle", {
          trigger,
          ownerId,
          mode,
        });
        inFlight = false;
        activeCycle = null;
      }
    };

    await wakeupScheduler.start(async (wakeupTrigger) => {
      loggerService.debug("[ScheduledTaskWorker] Received scheduled task wakeup", {
        ownerId,
        mode,
        source: wakeupTrigger.source,
        taskId: wakeupTrigger.taskId,
        scheduledFor: wakeupTrigger.scheduledFor?.toISOString(),
      });
      await runCycle("wakeup");
    });

    await wakeupService.rehydrateActiveTasks();

    await runCycle("startup");
    const timer = setInterval(() => {
      void runCycle("interval");
    }, intervalMs);

    loggerService.info("[ScheduledTaskWorker] Started scheduled task worker host", {
      ownerId,
      intervalMs,
      mode,
    });

    return {
      async stop() {
        clearInterval(timer);
        await wakeupScheduler.stop();
        shutdownController.abort(new Error("scheduled_task_worker_stopping"));
        if (activeCycle) {
          await Promise.race([
            activeCycle.catch(() => undefined),
            new Promise<void>(resolve => setTimeout(resolve, leaseDurationMs)),
          ]);
        }
      },
    };
  };
}

export async function startSchedulerWorkerHost(
  options: SchedulerWorkerHostStartOptions = {},
): Promise<WorkerHostHandle | null> {
  return createSchedulerWorkerHostStarter()({
    initializeRuntime: options.initializeRuntime ?? true,
    mode: options.mode ?? "dedicated-worker",
  });
}

export async function startInlineSchedulerHost(): Promise<WorkerHostHandle | null> {
  return createSchedulerWorkerHostStarter()({
    initializeRuntime: false,
    mode: "inline",
  });
}
