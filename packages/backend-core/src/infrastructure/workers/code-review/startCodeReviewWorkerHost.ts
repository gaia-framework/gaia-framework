import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import type { CodeReviewWorker } from "../../../modules/code-review/application/services/CodeReviewWorker.js";
import { CodeReviewTypes } from "../../../modules/code-review/infrastructure/di/types.js";
import type { CodeReviewRuntimeConfig } from "../../../modules/code-review/application/ports/CodeReviewRuntimeConfig.js";
import type { WorkerHostHandle } from "../../../shared/runtime/workers/WorkerHostHandle.js";
import { initializeMaintenanceWorkerRuntime } from "../../bootstrap/bootstrapGaiaBackend.js";
import { getActiveContainer } from "../../runtime/runtimeContext.js";

export type CodeReviewWorkerHostMode = "inline" | "dedicated-worker";

export interface CodeReviewWorkerHostDependencies {
  initializeRuntime: () => Promise<void>;
  getConfigService: () => ConfigService;
  getRuntimeConfig: () => CodeReviewRuntimeConfig;
  getLoggerService: () => LoggerService;
  getWorker: () => CodeReviewWorker;
  scheduleInterval: typeof setInterval;
  clearScheduledInterval: typeof clearInterval;
}

const defaultDependencies: CodeReviewWorkerHostDependencies = {
  initializeRuntime: async () => { await initializeMaintenanceWorkerRuntime(); },
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getRuntimeConfig: () => getActiveContainer().get<CodeReviewRuntimeConfig>(CodeReviewTypes.CodeReviewRuntimeConfig),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getWorker: () => getActiveContainer().get<CodeReviewWorker>(CodeReviewTypes.CodeReviewWorker),
  scheduleInterval: setInterval,
  clearScheduledInterval: clearInterval,
};

export function createCodeReviewWorkerHostStarter(
  dependencies: CodeReviewWorkerHostDependencies = defaultDependencies,
) {
  return async function startCodeReviewWorkerHost(options: {
    initializeRuntime?: boolean;
    mode?: CodeReviewWorkerHostMode;
  } = {}): Promise<WorkerHostHandle | null> {
    if (options.initializeRuntime ?? true) await dependencies.initializeRuntime();
    const runtime = dependencies.getRuntimeConfig();
    const logger = dependencies.getLoggerService();
    const mode = options.mode ?? "dedicated-worker";
    const config = runtime.worker();
    if (!runtime.isEnabled() || config.hostMode === "disabled" || config.hostMode !== mode) {
      logger.info("[CodeReviewWorker] Worker host is not enabled for this process", {
        enabled: runtime.isEnabled(),
        configuredMode: config.hostMode,
        processMode: mode,
      });
      return null;
    }
    const worker = dependencies.getWorker();
    const hostAbort = new AbortController();
    let inFlight: Promise<void> | undefined;
    const runCycle = () => {
      if (inFlight) return inFlight;
      inFlight = worker.runCycle(hostAbort.signal)
        .then(result => logger.debug("[CodeReviewWorker] Completed worker cycle", result))
        .catch(error => logger.error("[CodeReviewWorker] Worker cycle failed", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        }))
        .finally(() => { inFlight = undefined; });
      return inFlight;
    };
    void runCycle();
    const timer = dependencies.scheduleInterval(() => void runCycle(), config.pollIntervalMs);
    if (mode === "inline") timer.unref?.();
    logger.info("[CodeReviewWorker] Started code-review worker host", {
      mode,
      pollIntervalMs: config.pollIntervalMs,
    });
    return {
      async stop() {
        dependencies.clearScheduledInterval(timer);
        hostAbort.abort(new Error("Code-review worker host is stopping"));
        if (!inFlight) return;
        await waitForBoundedDrain(inFlight, config.leaseDurationMs);
      },
    };
  };
}

async function waitForBoundedDrain(inFlight: Promise<void>, maximumWaitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      inFlight,
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, maximumWaitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const startCodeReviewWorkerHost = createCodeReviewWorkerHostStarter();

export async function startInlineCodeReviewWorkerHost(): Promise<WorkerHostHandle | null> {
  return startCodeReviewWorkerHost({ initializeRuntime: false, mode: "inline" });
}
