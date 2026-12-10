import { startSubagentDispatchHost } from '../workers/subagents/startSubagentDispatchHost.js';
import { ConfigService } from "@gaia-framework/config";
import { startInlineRunRecoveryHost } from '../../core/infrastructure/workers/runs/startInlineRunRecoveryHost.js';
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import { createErrorHandler } from "../../core/infrastructure/api/v1/middleware/errorMiddleware.js";
import type { ErrorRequestHandler } from "express";
import { once } from "node:events";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import {
  startInlineSchedulerHost,
} from "../workers/startSchedulingWorkerHost.js";
import {
  startInlineMaintenanceHost,
} from "../workers/maintenance/startMaintenanceWorkerHost.js";
import { startUserEventsWorkerHost } from "../../core/infrastructure/workers/user-events/startUserEventsWorkerHost.js";
import { startConnectedDeviceLivenessHost } from "../../modules/devices/infrastructure/workers/startConnectedDeviceLivenessHost.js";
import { startMemoryConsolidationHost } from '../workers/memory/startMemoryConsolidationHost.js';
import { startInlineMemoryIndexingHost } from "../workers/memory/startMemoryIndexingWorkerHost.js";
import { startInlineEmbeddingIndexingHost } from "../workers/embeddings/startEmbeddingIndexingWorkerHost.js";
import { startInlineConversationRecallIndexingHost } from "../workers/conversation-recall/startConversationRecallIndexingWorkerHost.js";
import { startInlineCodeReviewWorkerHost } from "../workers/code-review/startCodeReviewWorkerHost.js";
import { DatabaseClient } from "../persistence/client/DatabaseClient.js";
import { buildExpressApp, startManagedServer } from "../server/server.js";
import { shutdownGaiaTelemetry } from "../telemetry/instrumentation.js";
import { GaiaBackendOptions, GaiaBackendContext, GaiaBackendHandle, GaiaServerHandle } from "../types/GaiaBackendOptions.js";
import { gaiaProcessHealth } from "../runtime/GaiaProcessHealth.js";
import { reconcileQueuedWebhookRuns } from "../../modules/webhooks/infrastructure/workers/reconcileQueuedWebhookRuns.js";
import { startConnectedDeviceEventEvaluationHost } from "../../modules/devices/infrastructure/workers/startConnectedDeviceEventEvaluationHost.js";
import { startConnectedDeviceMqttGatewayHost } from "../../modules/devices/infrastructure/workers/startConnectedDeviceMqttGatewayHost.js";
import { startRealtimeMediaWorkerHost } from "../../modules/realtime-media/infrastructure/workers/startRealtimeMediaWorkerHost.js";

export interface CreateGaiaBackendContextOptions {
  loggerService: LoggerService;
  configService: ConfigService;
  databaseClient: DatabaseClient;
  workerHosts?: WorkerHostHandle[];
  openapi?: NonNullable<GaiaBackendOptions['openapi']>;
  appFactory?: (loggerService: LoggerService, openapi?: NonNullable<GaiaBackendOptions['openapi']>) => GaiaBackendContext["app"];
  onShutdown?: () => Promise<void>;
}

export interface GaiaServerStartOptions {
  registerProcessHandlers?: boolean;
  errorHandler?: ErrorRequestHandler | false;
}

function createGaiaBackendShutdown(
  databaseClient: DatabaseClient,
  workerHosts: WorkerHostHandle[],
  loggerService: LoggerService,
  onShutdown?: () => Promise<void>,
): () => Promise<void> {
  let shutdownPromise: Promise<void> | undefined;

  return async () => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        gaiaProcessHealth.beginDrain();
        if (workerHosts.length > 0) {
          await Promise.allSettled(workerHosts.map((workerHost) => workerHost.stop()));
        }

        if (onShutdown) {
          await onShutdown();
        }

        await databaseClient.disconnect();

        try {
          await shutdownGaiaTelemetry();
        } catch (error) {
          loggerService.warn('[BackendLifecycle] Telemetry flush failed during shutdown', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        }
        gaiaProcessHealth.reset();
      })();
    }

    await shutdownPromise;
  };
}

export function createGaiaBackendHandle(
  context: GaiaBackendContext,
  onShutdown?: () => Promise<void>,
): GaiaBackendHandle {
  return {
    context,
    shutdown: createGaiaBackendShutdown(
      context.databaseClient,
      context.workerHosts ?? [],
      context.loggerService,
      onShutdown,
    ),
  };
}

export function createGaiaServerHandle(
  backend: GaiaBackendHandle,
  serverHandle: { server: import('node:http').Server | import('node:https').Server; shutdown(): Promise<void> },
): GaiaServerHandle {
  let shutdownPromise: Promise<void> | undefined;

  return {
    backend,
    server: serverHandle.server,
    shutdown: async () => {
      if (!shutdownPromise) {
        shutdownPromise = serverHandle.shutdown();
      }

      await shutdownPromise;
    },
  };
}

export function createGaiaBackendContext({
  loggerService,
  configService,
  databaseClient,
  workerHosts = [],
  appFactory = buildExpressApp,
  openapi,
}: CreateGaiaBackendContextOptions): GaiaBackendContext {
  return {
    app: appFactory(loggerService, openapi),
    loggerService,
    configService,
    databaseClient,
    workerHosts,
  };
}

export async function startInlineWorkerHosts(): Promise<WorkerHostHandle[]> {
  const starters = [
    startInlineRunRecoveryHost,
    async () => {
      await reconcileQueuedWebhookRuns();
      return null;
    },
    startSubagentDispatchHost,
    startInlineSchedulerHost,
    startInlineMaintenanceHost,
    () => startUserEventsWorkerHost({ mode: 'inline' }),
    startConnectedDeviceLivenessHost,
    startConnectedDeviceEventEvaluationHost,
    startConnectedDeviceMqttGatewayHost,
    startRealtimeMediaWorkerHost,
    startMemoryConsolidationHost,
    startInlineMemoryIndexingHost,
    startInlineEmbeddingIndexingHost,
    startInlineConversationRecallIndexingHost,
    startInlineCodeReviewWorkerHost,
  ];
  return startWorkerHosts(starters);
}

export async function startWorkerHosts(
  starters: readonly (() => Promise<WorkerHostHandle | null>)[],
): Promise<WorkerHostHandle[]> {
  const startedHosts: WorkerHostHandle[] = [];
  try {
    for (const startHost of starters) {
      const host = await startHost();
      if (host) startedHosts.push(host);
    }
    return startedHosts;
  } catch (error) {
    await stopWorkerHosts(startedHosts);
    throw error;
  }
}

export async function stopWorkerHosts(workerHosts: readonly WorkerHostHandle[]): Promise<void> {
  for (const host of [...workerHosts].reverse()) {
    try {
      await host.stop();
    } catch {
      // Preserve the triggering startup error after best-effort reverse-order cleanup.
    }
  }
}

export async function startGaiaServer(
  backend: GaiaBackendHandle,
  options?: GaiaServerStartOptions,
): Promise<GaiaServerHandle> {
  const { context } = backend;

  if (options?.errorHandler !== false) {
    context.app.use(options?.errorHandler ?? createErrorHandler(context.loggerService));
  }

  const serverHandle = startManagedServer(context.app, context.loggerService, {
    registerProcessHandlers: options?.registerProcessHandlers ?? false,
    onShutdown: async () => {
      await backend.shutdown();
    },
  });

  if (!serverHandle.server.listening) {
    await once(serverHandle.server, "listening");
  }

  return createGaiaServerHandle(backend, serverHandle);
}
