import { ConfigService } from "@gaia-framework/config";
import { WorkspaceReconciliationMaintenanceTask } from '../../../modules/workspaces/infrastructure/maintenance/WorkspaceReconciliationMaintenanceTask.js';
import { WorkspaceTypes } from '../../../modules/workspaces/infrastructure/di/types.js';
import { HostedComputerMaintenanceTask } from '../../../modules/workspaces/infrastructure/maintenance/HostedComputerMaintenanceTask.js';
import { RunRetentionMaintenanceTask } from "../../../core/infrastructure/maintenance/RunRetentionMaintenanceTask.js";
import { MediaDeletionMaintenanceTask } from "../../../core/infrastructure/maintenance/MediaDeletionMaintenanceTask.js";
import { MediaOrphanCleanupMaintenanceTask } from "../../../core/infrastructure/maintenance/MediaOrphanCleanupMaintenanceTask.js";
import { ScheduledTaskRetentionMaintenanceTask } from "../../../core/infrastructure/maintenance/ScheduledTaskRetentionMaintenanceTask.js";
import { RuntimeResourceCleanupMaintenanceTask } from '../../../core/infrastructure/maintenance/RuntimeResourceCleanupMaintenanceTask.js';
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { RedisClientManager } from "../../../shared/cache/redis/RedisClientManager.js";
import {
  MaintenanceTask,
  MaintenanceTaskResult,
} from "../../../shared/runtime/maintenance/MaintenanceTask.js";
import { startMaintenanceHost } from "../../../shared/runtime/maintenance/startMaintenanceHost.js";
import { WorkerHostHandle } from "../../../shared/runtime/workers/WorkerHostHandle.js";
import { initializeMaintenanceWorkerRuntime } from "../../bootstrap/bootstrapGaiaBackend.js";
import { RedisMaintenanceTaskLock } from "./RedisMaintenanceTaskLock.js";
import UserTypes from '../../../modules/user/infrastructure/di/types.js';
import { UserDeletionMaintenanceTask } from '../../../modules/user/infrastructure/maintenance/UserDeletionMaintenanceTask.js';
import { AccountAccessRecoveryEffectMaintenanceTask } from '../../../modules/user/infrastructure/maintenance/AccountAccessRecoveryEffectMaintenanceTask.js';
import { AccountEmailChangeNotificationMaintenanceTask } from '../../../modules/user/infrastructure/maintenance/AccountEmailChangeNotificationMaintenanceTask.js';
import AuthTypes from '../../../modules/auth/infrastructure/di/types.js';
import { PasskeyAaguidCatalogSyncMaintenanceTask } from '../../../modules/auth/infrastructure/maintenance/PasskeyAaguidCatalogSyncMaintenanceTask.js';
import { ConnectedDeviceEventRetentionMaintenanceTask } from '../../../modules/devices/infrastructure/maintenance/ConnectedDeviceEventRetentionMaintenanceTask.js';
import { ConnectedDeviceArtifactCleanupMaintenanceTask } from '../../../modules/devices/infrastructure/maintenance/ConnectedDeviceArtifactCleanupMaintenanceTask.js';
import { DeviceTypes } from '../../../modules/devices/infrastructure/di/types.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';
import { resolveGaiaRuntimeProfile } from "../../runtime/GaiaRuntimeProfile.js";
import type { MetricsService } from "../../../core/domain/ports/metrics/MetricsService.js";
import { EmbeddingGenerationRetentionMaintenanceTask } from "../../../core/infrastructure/maintenance/EmbeddingGenerationRetentionMaintenanceTask.js";
import { VoiceMaintenanceTask } from '../../../core/infrastructure/maintenance/VoiceMaintenanceTask.js';
import { McpConsentRetentionTask } from "../../../modules/integrations/infrastructure/maintenance/McpConsentRetentionTask.js";
import { WebRetrievalRetentionMaintenanceTask } from '../../../core/infrastructure/maintenance/WebRetrievalRetentionMaintenanceTask.js';

export type MaintenanceHostMode = 'inline' | 'dedicated-worker';

interface MaintenanceHostStartOptions {
  initializeRuntime?: boolean;
  mode?: MaintenanceHostMode;
}

export function resolveMaintenanceHostMode(
  configService: ConfigService,
): MaintenanceHostMode {
  return configService.getOptional<MaintenanceHostMode>('maintenance.hostMode') ?? 'inline';
}

export interface MaintenanceWorkerHostDependencies {
  initializeRuntime: () => Promise<void>;
  getConfigService: () => ConfigService;
  getLoggerService: () => LoggerService;
  getTasks: () => MaintenanceTask[];
  getRedisClientManager: () => RedisClientManager | undefined;
  getMetricsService: () => MetricsService | undefined;
}

const defaultMaintenanceWorkerHostDependencies: MaintenanceWorkerHostDependencies = {
  initializeRuntime: async () => {
    await initializeMaintenanceWorkerRuntime();
  },
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getTasks: () => [
    ...(getActiveContainer().isBound(HostedComputerMaintenanceTask) ? getActiveContainer().getAll(HostedComputerMaintenanceTask) : []),
    getActiveContainer().get<WorkspaceReconciliationMaintenanceTask>(WorkspaceTypes.WorkspaceReconciliationMaintenanceTask),
    getActiveContainer().get<VoiceMaintenanceTask>(CoreTypes.VoiceMaintenanceTask),
    getActiveContainer().get(McpConsentRetentionTask),
    getActiveContainer().get<WebRetrievalRetentionMaintenanceTask>(CoreTypes.WebRetrievalRetentionMaintenanceTask),
    getActiveContainer().get<RunRetentionMaintenanceTask>(
      CoreTypes.RunRetentionMaintenanceTask,
    ),
    getActiveContainer().get<MediaDeletionMaintenanceTask>(
      CoreTypes.MediaDeletionMaintenanceTask,
    ),
    getActiveContainer().get<MediaOrphanCleanupMaintenanceTask>(
      CoreTypes.MediaOrphanCleanupMaintenanceTask,
    ),
    getActiveContainer().get<RuntimeResourceCleanupMaintenanceTask>(
      CoreTypes.RuntimeResourceCleanupMaintenanceTask,
    ),
    getActiveContainer().get<EmbeddingGenerationRetentionMaintenanceTask>(
      CoreTypes.EmbeddingGenerationRetentionMaintenanceTask,
    ),
    getActiveContainer().get<ScheduledTaskRetentionMaintenanceTask>(
      CoreTypes.ScheduledTaskRetentionMaintenanceTask,
    ),
    getActiveContainer().get<ConnectedDeviceEventRetentionMaintenanceTask>(
      DeviceTypes.ConnectedDeviceEventRetentionMaintenanceTask,
    ),
    getActiveContainer().get<ConnectedDeviceArtifactCleanupMaintenanceTask>(
      DeviceTypes.ConnectedDeviceArtifactCleanupMaintenanceTask,
    ),
    getActiveContainer().get<UserDeletionMaintenanceTask>(
      UserTypes.UserDeletionMaintenanceTask,
    ),
    getActiveContainer().get<AccountAccessRecoveryEffectMaintenanceTask>(
      UserTypes.AccountAccessRecoveryEffectMaintenanceTask,
    ),
    getActiveContainer().get<AccountEmailChangeNotificationMaintenanceTask>(
      UserTypes.AccountEmailChangeNotificationMaintenanceTask,
    ),
    getActiveContainer().get<PasskeyAaguidCatalogSyncMaintenanceTask>(
      AuthTypes.PasskeyAaguidCatalogSyncMaintenanceTask,
    ),
  ],
  getRedisClientManager: () => {
    if (!getActiveContainer().isBound(CoreTypes.RedisClientManager)) {
      return undefined;
    }

    return getActiveContainer().get<RedisClientManager>(CoreTypes.RedisClientManager);
  },
  getMetricsService: () => {
    if (!getActiveContainer().isBound(CoreTypes.MetricsService)) {
      return undefined;
    }

    return getActiveContainer().get<MetricsService>(CoreTypes.MetricsService);
  },
};

async function startMaintenanceWorkerHostInternal(
  dependencies: MaintenanceWorkerHostDependencies,
  options: MaintenanceHostStartOptions,
): Promise<WorkerHostHandle | null> {
  if (options.initializeRuntime ?? true) {
    await dependencies.initializeRuntime();
  }

  const configService = dependencies.getConfigService();
  const loggerService = dependencies.getLoggerService();
  const mode = options.mode ?? 'dedicated-worker';
  const hostMode = resolveMaintenanceHostMode(configService);

  if (!shouldStartMaintenanceMode(mode, hostMode, loggerService))
    return null;

  if (!(configService.getOptionalBoolean("maintenance.enabled") ?? true)) {
    loggerService.info(
      "[MaintenanceWorker] Maintenance is disabled by configuration. Exiting.",
    );

    return null;
  }

  const tasks = dependencies.getTasks().filter((task) => task.enabled);

  if (tasks.length === 0) {
    loggerService.info(
      "[MaintenanceWorker] No maintenance tasks are enabled. Exiting.",
    );

    return null;
  }

  const intervalMs =
    configService.getOptionalNumber("maintenance.intervalMs") ?? 3_600_000;
  const runOnStartup =
    configService.getOptionalBoolean("maintenance.runOnStartup") ?? true;
  const lockEnabled =
    configService.getOptionalBoolean("maintenance.lock.enabled") ?? true;
  const lockTtlMs =
    configService.getOptionalNumber("maintenance.lock.ttlMs") ?? 1_800_000;
  const lockKeyPrefix =
    configService.getOptionalString("maintenance.lock.keyPrefix") ??
    "gaia:maintenance:lock";
  const redisClientManager = dependencies.getRedisClientManager();
  const redisLock =
    lockEnabled && redisClientManager?.isConnected()
      ? new RedisMaintenanceTaskLock(
        redisClientManager.getClient(),
        lockKeyPrefix,
        lockTtlMs,
        loggerService,
        dependencies.getMetricsService(),
      )
      : null;

  if (resolveGaiaRuntimeProfile(configService).distributed && !redisLock) {
    throw new Error(
      "Distributed maintenance requires an active Redis-backed maintenance lock",
    );
  }

  loggerService.debug("[MaintenanceWorker] Evaluated maintenance worker configuration", {
    taskNames: tasks.map((task) => task.name),
    mode,
    hostMode,
    intervalMs,
    runOnStartup,
    lockEnabled,
    lockTtlMs,
    lockKeyPrefix,
    redisConnected: !!redisClientManager?.isConnected(),
  });

  if (lockEnabled && !redisLock) {
    const metadata = {
      redisEnabled: configService.getOptionalBoolean("cache.redis.enabled") ?? false,
      nodeEnv: configService.getString("nodeEnv"),
    };

    if (configService.getString("nodeEnv") === "production") {
      loggerService.warn(
        "[MaintenanceWorker] Distributed maintenance locking is enabled but Redis is unavailable; maintenance will run without cross-process coordination",
        metadata,
      );
    } else {
      loggerService.info(
        "[MaintenanceWorker] Redis is unavailable; maintenance will run without cross-process coordination",
        metadata,
      );
    }
  }

  loggerService.info("[MaintenanceWorker] Starting maintenance worker host", {
    taskNames: tasks.map((task) => task.name),
    mode,
    hostMode,
    intervalMs,
    runOnStartup,
    distributedLock: !!redisLock,
  });

  return startMaintenanceHost({
    logger: loggerService,
    tasks,
    intervalMs,
    runOnStartup,
    executeTask: async (task, context) => {
      const logResult = (result?: MaintenanceTaskResult | void) => {
        const details = result?.details;
        const hasNumericDeletes = Object.values(details ?? {}).some(
          (value) => typeof value === "number" && value > 0,
        );

        const logMethod = hasNumericDeletes ? "info" : "debug";

        loggerService[logMethod](
          `[MaintenanceWorker] Task ${task.name} completed`,
          {
            trigger: context.trigger,
            summary: result?.summary,
            ...(details ? { details } : {}),
          },
        );
      };

      try {
        loggerService.debug("[MaintenanceWorker] Checking maintenance task", {
          taskName: task.name,
          trigger: context.trigger,
          now: context.now.toISOString(),
          distributedLock: !!redisLock,
        });

        if (redisLock) {
          const locked = await redisLock.runWithLock(task.name, lockSignal => {
            const abortController = new AbortController();

            const abort = () => abortController.abort(
              lockSignal.reason ?? context.abortSignal?.reason,
            );

            lockSignal.addEventListener("abort", abort, { once: true });
            context.abortSignal?.addEventListener("abort", abort, { once: true });

            if (lockSignal.aborted || context.abortSignal?.aborted) {
              abort();
            }

            return task.run({
              ...context,
              abortSignal: abortController.signal,
            }).finally(() => {
              lockSignal.removeEventListener("abort", abort);
              context.abortSignal?.removeEventListener("abort", abort);
            });
          });

          if (!locked.acquired) {
            loggerService.debug(
              "[MaintenanceWorker] Skipping maintenance task because its lock is already held elsewhere",
              {
                taskName: task.name,
                trigger: context.trigger,
              },
            );

            return;
          }

          loggerService.debug("[MaintenanceWorker] Executed maintenance task under Redis lock", {
            taskName: task.name,
            trigger: context.trigger,
          });

          logResult(locked.result);

          return;
        }

        loggerService.debug("[MaintenanceWorker] Executing maintenance task without distributed lock", {
          taskName: task.name,
          trigger: context.trigger,
        });

        const result = await task.run(context);

        logResult(result);
      } catch (error: unknown) {
        loggerService.error(
          "[MaintenanceWorker] Maintenance task failed",
          {
            taskName: task.name,
            trigger: context.trigger,
            reason: error instanceof Error ? error.name : "UnknownError",
          },
        );
      }
    },
  });
}

function shouldStartMaintenanceMode(
  mode: MaintenanceHostMode,
  hostMode: MaintenanceHostMode,
  loggerService: LoggerService,
): boolean {
  if (mode === hostMode)
    return true;

  const message = mode === "dedicated-worker"
    ? "[MaintenanceWorker] Not starting dedicated maintenance worker because inline maintenance hosting is configured; the API process will host the maintenance loop"
    : "[MaintenanceWorker] Not starting inline maintenance host because dedicated maintenance worker mode is configured";

  loggerService.info(message, { hostMode });

  return false;
}

export function createMaintenanceWorkerHostStarter(
  dependencies: MaintenanceWorkerHostDependencies = defaultMaintenanceWorkerHostDependencies,
): (options?: MaintenanceHostStartOptions) => Promise<WorkerHostHandle | null> {
  return async function startMaintenanceWorkerHost(
    options: MaintenanceHostStartOptions = {},
  ): Promise<WorkerHostHandle | null> {
    return startMaintenanceWorkerHostInternal(dependencies, {
      initializeRuntime: options.initializeRuntime ?? true,
      mode: options.mode ?? 'dedicated-worker',
    });
  };
}

export const startMaintenanceWorkerHost = createMaintenanceWorkerHostStarter();

export async function startInlineMaintenanceHost(): Promise<WorkerHostHandle | null> {
  return startMaintenanceWorkerHostInternal(defaultMaintenanceWorkerHostDependencies, {
    initializeRuntime: false,
    mode: 'inline',
  });
}
