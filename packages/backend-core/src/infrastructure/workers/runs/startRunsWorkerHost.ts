import { startSubagentDispatchHost } from '../subagents/startSubagentDispatchHost.js';
import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";
import { ConfigService } from "@gaia-framework/config";
import { RunEngine } from "../../../core/domain/services/runs/RunEngine.js";
import { RunProcessingLeaseService } from "../../../core/domain/services/runs/RunProcessingLeaseService.js";
import { RunRecoveryService } from "../../../core/domain/services/runs/RunRecoveryService.js";
import { RunSchedulingPolicy } from "../../../core/domain/services/runs/RunSchedulingPolicy.js";
import { MetricsService } from "../../../core/domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { createRedisClient } from "../../../core/infrastructure/orchestration/bullmq/redis.js";
import { startRunWorker, type RunWorkerQueueRecoveryTiming } from "../../../core/infrastructure/workers/runs/startRunWorker.js";
import { initializeRunWorkerRuntime } from "../../bootstrap/bootstrapGaiaBackend.js";
import { WorkerHostHandle } from "../../../shared/runtime/workers/WorkerHostHandle.js";
import { getBullmqWorkerRuntimeOptions } from "../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import { getActiveContainer } from "../../runtime/runtimeContext.js";
import { RunSteeringSource } from "../../../core/domain/services/runs/RunSteering.js";
import type { RedisClientManager } from '../../../shared/cache/redis/RedisClientManager.js';

export async function startRunsWorkerHost(options?: {
  initializeRuntime?: boolean;
  queueRecoveryTiming?: RunWorkerQueueRecoveryTiming;
}): Promise<WorkerHostHandle | null> {
  if (options?.initializeRuntime ?? true) {
    await initializeRunWorkerRuntime();
  }

  const container = getActiveContainer();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const loggerService = container.get<LoggerService>(CoreTypes.LoggerService);
  const runtimeOptions = getBullmqWorkerRuntimeOptions(configService);

  if (!runtimeOptions.bullmqEnabled) {
    loggerService.info(
      `[run-worker] Not starting BullMQ worker: cache.redis.enabled=${runtimeOptions.redisEnabled}, queues.defaultProvider=${runtimeOptions.queueProvider}. Exiting.`,
    );

    return null;
  }

  const unregisterSteering = process.env.GAIA_CODE_WORKER_PORT && process.env.GAIA_DEPLOYMENT_MODE === 'distributed'
    ? container.get(RunSteeringSource).register((await import('../../code/CodeWorker.js')).codeWorkerSteering())
    : undefined;

  const redisClient = createRedisClient(
    runtimeOptions.redisUrl,
    runtimeOptions.redisPassword,
    runtimeOptions.redisMode,
    runtimeOptions.redisServername,
  );

  const metricsService = container.get<MetricsService>(CoreTypes.MetricsService);
  const runEngine = container.get<RunEngine>(CoreTypes.RunEngine);
  const runSchedulingPolicy = container.get<RunSchedulingPolicy>(
    CoreTypes.RunSchedulingPolicy,
  );
  const runProcessingLeaseService = container.get<RunProcessingLeaseService>(
    CoreTypes.RunProcessingLeaseService,
  );
  const runRecoveryService = container.get<RunRecoveryService>(
    CoreTypes.RunRecoveryService,
  );
  const workerId = `run-worker:${process.pid}:${randomUUID()}`;
  const executionRedis = container.get<RedisClientManager>(CoreTypes.RedisClientManager);
  const recoveryEnabled =
    configService.getOptionalBoolean("queues.registry.runs.recovery.enabled") ?? true;
  const recoveryIntervalMs =
    configService.getOptionalNumber("queues.registry.runs.recovery.intervalMs") ??
    30_000;

  let recoveryTimer: NodeJS.Timeout | undefined;
  let recoveryInFlight = false;

  const recoverRuns = async (source: "startup" | "interval") => {
    if (!recoveryEnabled || recoveryInFlight) {
      return;
    }

    recoveryInFlight = true;

    try {
      const recoveredCount = await runRecoveryService.recoverStaleRuns();

      if (recoveredCount > 0) {
        loggerService.info("[RunWorker] Recovered stale runs", {
          source,
          recoveredCount,
        });
      }
    } catch (error: any) {
      loggerService.error("[RunWorker] Failed while recovering stale runs", {
        source,
        error: error?.message || String(error),
      });
    } finally {
      recoveryInFlight = false;
    }
  };

  const workerInstances: Worker[] = runSchedulingPolicy
    .listWorkerQueues()
    .map((queueConfig) => {
      return startRunWorker(
        runEngine,
        runProcessingLeaseService,
        redisClient,
        loggerService,
        metricsService,
        `${workerId}:${queueConfig.dispatchClass}`,
        queueConfig.dispatchClass,
        queueConfig.queueName,
        queueConfig.queuePrefix,
        queueConfig.concurrency,
        () => executionRedis.isConnected(),
        options?.queueRecoveryTiming,
      );
    });

  await recoverRuns("startup");
  const subagentHost = await startSubagentDispatchHost();

  if (recoveryEnabled) {
    recoveryTimer = setInterval(() => {
      void recoverRuns("interval");
    }, recoveryIntervalMs);
  }

  return {
    async stop() {
      await subagentHost.stop();

      if (recoveryTimer) {
        clearInterval(recoveryTimer);
      }

      await Promise.all(workerInstances.map((worker) => worker?.close?.()));
      unregisterSteering?.();
    },
  };
}
