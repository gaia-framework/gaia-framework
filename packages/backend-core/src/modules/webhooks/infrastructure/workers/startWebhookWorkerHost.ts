import { Worker } from "bullmq";
import { WebhookJobProcessor } from "../jobs/processor/WebhookJobProcessor.js";
import { startWebhookWorker } from "./startWebhookWorker.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { createRedisClient } from "./redis.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WebhookTypes } from "../di/types.js";
import { ExecutionRunTypes } from "../../../executions/infrastructure/di/types.js";
import { initializeWebhookWorkerRuntime } from "../../../../infrastructure/bootstrap/bootstrapGaiaBackend.js";
import { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import { getBullmqWorkerRuntimeOptions } from "../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import { reconcileQueuedWebhookRuns } from "./reconcileQueuedWebhookRuns.js";

export async function startWebhookWorkerHost(options?: { initializeRuntime?: boolean }): Promise<WorkerHostHandle | null> {
  if (options?.initializeRuntime ?? true) {
    await initializeWebhookWorkerRuntime();
  }

  const container = getActiveContainer();
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const loggerService = container.get<LoggerService>(CoreTypes.LoggerService);
  const runtimeOptions = getBullmqWorkerRuntimeOptions(configService);

  if (!runtimeOptions.bullmqEnabled) {
    loggerService.info(
      `[webhook-worker] Not starting BullMQ worker: cache.redis.enabled=${runtimeOptions.redisEnabled}, queues.defaultProvider=${runtimeOptions.queueProvider}. Exiting.`,
    );
    return null;
  }
  const webhookQueueName =
    configService.getOptionalString("queues.registry.webhooks.queueName") ||
    "webhook-jobs";
  const webhookQueuePrefix =
    configService.getOptionalString("queues.registry.webhooks.bullmq.prefix") ||
    `bull:{${webhookQueueName}}`;

  const redisClient = createRedisClient(
    runtimeOptions.redisUrl,
    runtimeOptions.redisPassword,
    runtimeOptions.redisMode,
    runtimeOptions.redisServername,
  );

  const webhookJobProcessor = container.get<WebhookJobProcessor>(
    WebhookTypes.WebhookJobProcessor,
  );
  const executionRunAppService = container.get<any>(
    ExecutionRunTypes.ExecutionRunAppService,
  );
  const webhookDeliveryAppService = container.get<any>(
    WebhookTypes.WebhookDeliveryAppService,
  );
  const blobStorageService = container.get<any>(CoreTypes.BlobStorageService);

  await reconcileQueuedWebhookRuns();
  const shutdownController = new AbortController();

  const workerInstance: Worker = startWebhookWorker(
    webhookJobProcessor,
    redisClient,
    loggerService,
    executionRunAppService,
    webhookDeliveryAppService,
    blobStorageService,
    webhookQueueName,
    webhookQueuePrefix,
    shutdownController.signal,
  );

  return {
    async stop() {
      shutdownController.abort(new Error("webhook_worker_stopping"));
      await workerInstance?.close?.();
      await redisClient.quit();
    },
  };
}
