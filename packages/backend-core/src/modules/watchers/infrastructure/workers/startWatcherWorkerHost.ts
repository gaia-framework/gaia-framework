import type { ConfigService } from "@gaia-framework/config";
import type { Container } from "inversify";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { resolveHostModeFromBullmqDurability, type BullmqDerivedWorkerHostMode } from "../../../../shared/runtime/workers/getBullmqWorkerRuntimeOptions.js";
import type { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import { WatcherService } from "../../application/WatcherService.js";
import { KnexWatcherRepository } from "../persistence/KnexWatcherRepository.js";
import { WatcherWakeups } from "./WatcherWakeups.js";

export async function startWatcherWorkerHost(container: Container, mode: BullmqDerivedWorkerHostMode): Promise<WorkerHostHandle | null> {
  const config = container.get<ConfigService>(CoreTypes.ConfigService);
  if (config.getOptionalBoolean("watchers.enabled") === false || resolveHostModeFromBullmqDurability(config) !== mode) return null;

  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const watchers = container.get(WatcherService);
  const repository = container.get(KnexWatcherRepository);
  const wakeups = container.get(WatcherWakeups);
  const shutdown = new AbortController();
  let active: Promise<void> | undefined;

  async function processDue(): Promise<void> {
    try {
      await watchers.runCycle(shutdown.signal);
      const next = await repository.nextWakeAt();
      if (next && !shutdown.signal.aborted) {
        wakeups.request("next", new Date(Math.max(Date.parse(next), Date.now() + 250)));
      }
    } catch (error) {
      if (!shutdown.signal.aborted) logger.error("[Watchers] SQL sweep failed", { category: error instanceof Error ? error.name : "unknown_error" });
    }
  }

  function sweep(): Promise<void> {
    if (shutdown.signal.aborted) return Promise.resolve();
    active ??= processDue().finally(() => { active = undefined; });
    return active;
  }

  await wakeups.start(sweep);
  void sweep();
  const timer = setInterval(() => { void sweep(); }, config.getOptionalNumber("watchers.pollIntervalMs") ?? 15_000);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      shutdown.abort();
      await active;
      await wakeups.stop();
    },
  };
}
