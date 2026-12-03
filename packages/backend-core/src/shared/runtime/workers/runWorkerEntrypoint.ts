import { WorkerHostHandle } from "./WorkerHostHandle.js";
import { shutdownGaiaTelemetry } from "../../../infrastructure/telemetry/instrumentation.js";

export interface WorkerEntrypointLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

interface RunWorkerEntrypointOptions {
  logger: WorkerEntrypointLogger;
  start: () => Promise<WorkerHostHandle | null>;
  initErrorMessage: string;
  shutdownMessage: string;
  cleanup?: () => Promise<void>;
}

async function shutdownTelemetry(logger: WorkerEntrypointLogger): Promise<void> {
  try {
    await shutdownGaiaTelemetry();
  } catch (error) {
    logger.warn('[WorkerEntrypoint] Telemetry flush failed during shutdown', {
      reason: error instanceof Error ? error.name : 'UnknownError',
    });
  }
}

export async function runWorkerEntrypoint(
  options: RunWorkerEntrypointOptions,
): Promise<void> {
  const { logger, start, initErrorMessage, shutdownMessage, cleanup } = options;

  let pendingSignal: string | undefined;
  let requestShutdown = (signal: string): void => {
    pendingSignal ??= signal;
  };

  process.on("SIGINT", () => requestShutdown("SIGINT"));
  process.on("SIGTERM", () => requestShutdown("SIGTERM"));

  try {
    const host = await start();
    let isShuttingDown = false;

    if (!host) {
      await cleanup?.();
      await shutdownTelemetry(logger);
      process.exit(0);
    }

    const shutdown = async (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;

      logger.info(shutdownMessage, { signal });
      try {
        await host.stop();
        await cleanup?.();
        await shutdownTelemetry(logger);
        process.exit(0);
      } catch (error) {
        console.error(`${shutdownMessage} failed:`, error);
        await shutdownTelemetry(logger);
        process.exit(1);
      }
    };

    requestShutdown = (signal) => { void shutdown(signal); };
    if (pendingSignal) await shutdown(pendingSignal);
  } catch (err: any) {
    console.error(initErrorMessage, err);
    try {
      await cleanup?.();
    } catch {
      // Preserve the triggering initialization failure.
    }
    try {
      await shutdownGaiaTelemetry();
    } catch {
      // Ignore telemetry shutdown errors on fatal startup failure.
    }
    process.exit(1);
  }
}
