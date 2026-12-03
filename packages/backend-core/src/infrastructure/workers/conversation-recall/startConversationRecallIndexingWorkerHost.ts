import type { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallIndexingWorker } from "../../../core/application/services/conversation-recall/ConversationRecallIndexingWorker.js";
import type { ConversationRecallSearchAppService } from "../../../core/application/services/conversation-recall/ConversationRecallSearchAppService.js";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import type { WorkerHostHandle } from "../../../shared/runtime/workers/WorkerHostHandle.js";
import { initializeMaintenanceWorkerRuntime } from "../../bootstrap/bootstrapGaiaBackend.js";
import { getActiveContainer } from "../../runtime/runtimeContext.js";

export type ConversationRecallIndexingHostMode = "inline" | "dedicated-worker";

interface ConversationRecallIndexingHostOptions {
  initializeRuntime?: boolean;
  mode?: ConversationRecallIndexingHostMode;
}

export interface ConversationRecallIndexingWorkerHostDependencies {
  initializeRuntime: () => Promise<void>;
  getConfigService: () => ConfigService;
  getLoggerService: () => LoggerService;
  getWorker: () => ConversationRecallIndexingWorker;
  getSearchService: () => ConversationRecallSearchAppService;
}

const defaultDependencies: ConversationRecallIndexingWorkerHostDependencies = {
  initializeRuntime: async () => {
    await initializeMaintenanceWorkerRuntime();
  },
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getWorker: () => getActiveContainer().get<ConversationRecallIndexingWorker>(CoreTypes.ConversationRecallIndexingWorker),
  getSearchService: () => getActiveContainer().get<ConversationRecallSearchAppService>(CoreTypes.ConversationRecallSearchAppService),
};

export function createConversationRecallIndexingWorkerHostStarter(
  dependencies: ConversationRecallIndexingWorkerHostDependencies = defaultDependencies,
) {
  return async function startConversationRecallIndexingWorkerHost(
    options: ConversationRecallIndexingHostOptions = {},
  ): Promise<WorkerHostHandle | null> {
    if (options.initializeRuntime ?? true) await dependencies.initializeRuntime();

    const config = dependencies.getConfigService();
    const logger = dependencies.getLoggerService();
    const mode = options.mode ?? "dedicated-worker";
    const hostMode = config.getOptional<string>("conversationRecall.indexing.hostMode") ?? "inline";
    if (!(config.getOptionalBoolean("conversationRecall.enabled") ?? false)) {
      logger.info("[ConversationRecallIndexingWorker] Conversation recall is disabled");
      return null;
    }
    if (hostMode === "disabled" || !(config.getOptionalBoolean("conversationRecall.indexing.enabled") ?? true)) {
      logger.info("[ConversationRecallIndexingWorker] Conversation recall indexing is disabled");
      return null;
    }
    if (mode !== hostMode) {
      logger.info("[ConversationRecallIndexingWorker] Skipping worker host because another host mode is configured", {
        mode,
        hostMode,
      });
      return null;
    }

    const semanticMode = config.getOptional<string>("conversationRecall.search.semantic.mode") ?? "auto";
    if (semanticMode !== "disabled") {
      try {
        if (!(await dependencies.getSearchService().validateSemanticConfiguration())) {
          logger.info("[ConversationRecallIndexingWorker] Semantic retrieval is unavailable; lexical indexing will continue");
        }
      } catch (error) {
        if (semanticMode === "required") throw error;
        logger.warn("[ConversationRecallIndexingWorker] Semantic configuration check failed; lexical indexing will continue", {
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }

    const worker = dependencies.getWorker();
    const pollIntervalMs = positiveInteger(config.getOptionalNumber("conversationRecall.indexing.pollIntervalMs"), 5_000);
    const shutdownController = new AbortController();
    let inFlight: Promise<void> | undefined;
    const runCycle = (trigger: "startup" | "interval") => {
      if (inFlight) {
        logger.debug("[ConversationRecallIndexingWorker] Skipping overlapping indexing cycle", { trigger });
        return inFlight;
      }
      inFlight = worker.runCycle(undefined, shutdownController.signal)
        .then(result => logger.debug("[ConversationRecallIndexingWorker] Completed indexing cycle", { trigger, ...result }))
        .catch(error => logger.error("[ConversationRecallIndexingWorker] Indexing cycle failed", {
          trigger,
          reason: error instanceof Error ? error.message : String(error),
        }))
        .finally(() => { inFlight = undefined; });
      return inFlight;
    };

    await runCycle("startup");
    const timer = setInterval(() => void runCycle("interval"), pollIntervalMs);
    timer.unref?.();
    logger.info("[ConversationRecallIndexingWorker] Started conversation recall indexing host", {
      mode,
      hostMode,
      pollIntervalMs,
    });
    return {
      async stop() {
        clearInterval(timer);
        shutdownController.abort(new Error("conversation_recall_indexing_host_stopping"));
        await inFlight;
      },
    };
  };
}

export const startConversationRecallIndexingWorkerHost = createConversationRecallIndexingWorkerHostStarter();

export async function startInlineConversationRecallIndexingHost(): Promise<WorkerHostHandle | null> {
  return startConversationRecallIndexingWorkerHost({ initializeRuntime: false, mode: "inline" });
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
