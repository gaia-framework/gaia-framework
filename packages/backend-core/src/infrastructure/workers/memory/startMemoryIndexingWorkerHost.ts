import { startMemoryConsolidationHost } from './startMemoryConsolidationHost.js';
import { ConfigService } from "@gaia-framework/config";
import { MemoryIndexingWorker } from "../../../core/application/services/memory/MemoryIndexingWorker.js";
import { MemorySearchAppService } from "../../../core/application/services/memory/MemorySearchAppService.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { WorkerHostHandle } from "../../../shared/runtime/workers/WorkerHostHandle.js";
import { initializeMaintenanceWorkerRuntime } from "../../bootstrap/bootstrapGaiaBackend.js";
import { getActiveContainer } from "../../runtime/runtimeContext.js";

export type MemoryIndexingHostMode = "inline" | "dedicated-worker";

interface MemoryIndexingHostOptions {
  initializeRuntime?: boolean;
  mode?: MemoryIndexingHostMode;
}

export interface MemoryIndexingWorkerHostDependencies {
  initializeRuntime: () => Promise<void>;
  getConfigService: () => ConfigService;
  getLoggerService: () => LoggerService;
  getWorker: () => MemoryIndexingWorker;
  getSearchService: () => MemorySearchAppService;
}

const defaultDependencies: MemoryIndexingWorkerHostDependencies = {
  initializeRuntime: async () => {
    await initializeMaintenanceWorkerRuntime();
  },
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getWorker: () => getActiveContainer().get<MemoryIndexingWorker>(CoreTypes.MemoryIndexingWorker),
  getSearchService: () => getActiveContainer().get<MemorySearchAppService>(CoreTypes.MemorySearchAppService),
};

export function createMemoryIndexingWorkerHostStarter(
  dependencies: MemoryIndexingWorkerHostDependencies = defaultDependencies,
) {
  return async function startMemoryIndexingWorkerHost(
    options: MemoryIndexingHostOptions = {},
  ): Promise<WorkerHostHandle | null> {
    if (options.initializeRuntime ?? true) {
      await dependencies.initializeRuntime();
    }

    const config = dependencies.getConfigService();
    const logger = dependencies.getLoggerService();
    const mode = options.mode ?? "dedicated-worker";
    const hostMode = config.getOptional<MemoryIndexingHostMode>("memory.indexing.hostMode") ?? "inline";
    const semanticMode = config.getOptional<string>("memory.search.semantic.mode") ?? "auto";
    if (!(config.getOptionalBoolean("memory.indexing.enabled") ?? true) || semanticMode === "disabled") {
      logger.info("[MemoryIndexingWorker] Memory semantic indexing is disabled");
      return null;
    }
    if (mode !== hostMode) {
      logger.info("[MemoryIndexingWorker] Skipping worker host because another host mode is configured", {
        mode,
        hostMode,
      });
      return null;
    }

    if (!(await dependencies.getSearchService().validateSemanticConfiguration())) {
      logger.info("[MemoryIndexingWorker] Semantic memory model is unavailable; indexing host will remain stopped");
      return null;
    }

    const worker = dependencies.getWorker();
    const pollIntervalMs = normalizePositiveInteger(
      config.getOptionalNumber("memory.indexing.pollIntervalMs"),
      5_000,
    );
    const shutdownController = new AbortController();
    let inFlight: Promise<void> | undefined;
    const runCycle = (trigger: "startup" | "interval") => {
      if (inFlight) {
        logger.debug("[MemoryIndexingWorker] Skipping overlapping indexing cycle", { trigger });
        return inFlight;
      }
      inFlight = worker.runCycle(undefined, shutdownController.signal)
        .then(result => {
          logger.debug("[MemoryIndexingWorker] Completed indexing cycle", { trigger, ...result });
        })
        .catch(error => {
          logger.error("[MemoryIndexingWorker] Indexing cycle failed", {
            trigger,
            reason: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    };

    await runCycle("startup");
    const timer = setInterval(() => {
      void runCycle("interval");
    }, pollIntervalMs);
    timer.unref?.();

    logger.info("[MemoryIndexingWorker] Started memory indexing host", {
      mode,
      hostMode,
      pollIntervalMs,
    });
    return {
      async stop() {
        clearInterval(timer);
        shutdownController.abort(new Error("memory_indexing_host_stopping"));
        await inFlight;
      },
    };
  };
}

const startIndexing = createMemoryIndexingWorkerHostStarter();
export async function startMemoryIndexingWorkerHost(options: MemoryIndexingHostOptions = {}): Promise<WorkerHostHandle | null> {
  if ((options.mode ?? 'dedicated-worker') === 'inline') return startIndexing(options);
  if (options.initializeRuntime ?? true) await initializeMaintenanceWorkerRuntime();
  const indexing = await startIndexing({ ...options, initializeRuntime:false });
  try {
    const consolidation = await startMemoryConsolidationHost('dedicated-worker');
    if (!consolidation) return indexing;
    return { async stop() { try { await consolidation.stop(); } finally { await indexing?.stop(); } } };
  } catch (error) { await indexing?.stop(); throw error; }
}

export async function startInlineMemoryIndexingHost(): Promise<WorkerHostHandle | null> {
  return startMemoryIndexingWorkerHost({ initializeRuntime: false, mode: "inline" });
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
