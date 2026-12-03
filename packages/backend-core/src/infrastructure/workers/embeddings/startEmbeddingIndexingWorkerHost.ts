import { ConfigService } from '@gaia-framework/config';
import type { KnowledgeDocumentWorker } from '../../../core/application/services/knowledge/KnowledgeDocumentWorker.js';
import type { EmbeddingIndexingWorker } from '../../../core/application/services/embeddings/EmbeddingIndexingWorker.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';
import { initializeMaintenanceWorkerRuntime } from '../../bootstrap/bootstrapGaiaBackend.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

export type EmbeddingIndexingHostMode = 'inline' | 'dedicated-worker' | 'disabled';

export async function startEmbeddingIndexingWorkerHost(
  options: {
    initializeRuntime?: boolean;
    mode?: Exclude<EmbeddingIndexingHostMode, 'disabled'>;
  } = {},
): Promise<WorkerHostHandle | null> {
  if (options.initializeRuntime ?? true) await initializeMaintenanceWorkerRuntime();
  const container = getActiveContainer();
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const mode = options.mode ?? 'dedicated-worker';
  const hostMode =
    config.getOptional<EmbeddingIndexingHostMode>('ai.embeddings.indexing.hostMode') ?? 'inline';
  if (
    !(config.getOptionalBoolean('ai.embeddings.indexing.enabled') ?? true) ||
    hostMode === 'disabled' ||
    hostMode !== mode
  )
    return null;

  const worker = container.get<EmbeddingIndexingWorker>(CoreTypes.EmbeddingIndexingWorker);
  const documents = container.get<KnowledgeDocumentWorker>(CoreTypes.KnowledgeDocumentWorker);
  const pollIntervalMs = positiveInteger(
    config.getOptionalNumber('ai.embeddings.indexing.pollIntervalMs'),
    5_000,
  );
  // Document extraction must not delay API readiness or unrelated projection maintenance.
  const hosts = [
    startPollingCycle(
      (signal) => worker.runCycle(undefined, signal),
      'EmbeddingIndexingWorker',
      pollIntervalMs,
      logger,
    ),
    startPollingCycle(
      (signal) => documents.runCycle(signal),
      'KnowledgeDocumentWorker',
      pollIntervalMs,
      logger,
    ),
  ];

  logger.info('[EmbeddingIndexingWorker] Started generic embedding indexing host', {
    mode,
    hostMode,
    pollIntervalMs,
  });

  return {
    async stop() {
      await Promise.all(hosts.map((host) => host.stop()));
    },
  };
}

export function startInlineEmbeddingIndexingHost(): Promise<WorkerHostHandle | null> {
  return startEmbeddingIndexingWorkerHost({ initializeRuntime: false, mode: 'inline' });
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function startPollingCycle(
  execute: (signal: AbortSignal) => Promise<unknown>,
  name: string,
  pollIntervalMs: number,
  logger: LoggerService,
): WorkerHostHandle {
  const shutdown = new AbortController();
  let inFlight: Promise<void> | undefined;

  const runCycle = () => {
    if (shutdown.signal.aborted || inFlight) return;

    inFlight = Promise.resolve()
      .then(() => execute(shutdown.signal))
      .then((result) => logger.debug(`[${name}] Completed cycle`, result))
      .catch((error) => {
        if (!shutdown.signal.aborted) {
          logger.error(`[${name}] Cycle failed`, {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        }
      })
      .finally(() => {
        inFlight = undefined;
      });
  };

  runCycle();
  const timer = setInterval(runCycle, pollIntervalMs);
  timer.unref?.();

  return {
    async stop() {
      clearInterval(timer);
      shutdown.abort(new Error('embedding_indexing_host_stopping'));
      await inFlight;
    },
  };
}
