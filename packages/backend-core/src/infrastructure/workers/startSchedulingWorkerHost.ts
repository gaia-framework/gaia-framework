import { startSchedulerWorkerHost as startTaskWorker } from "../../core/infrastructure/workers/scheduler/startSchedulerWorkerHost.js";
import { startWatcherWorkerHost } from "../../modules/watchers/infrastructure/workers/startWatcherWorkerHost.js";
import type { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { getActiveContainer } from "../runtime/runtimeContext.js";

export async function startSchedulerWorkerHost(
  options: { initializeRuntime?: boolean; mode?: "inline" | "dedicated-worker" } = {},
): Promise<WorkerHostHandle | null> {
  const tasks = await startTaskWorker(options);
  try {
    const watchers = await startWatcherWorkerHost(getActiveContainer(), options.mode ?? "dedicated-worker");
    if (!watchers) return tasks;
    if (!tasks) return watchers;

    return { async stop() { await Promise.all([watchers.stop(), tasks.stop()]); } };
  } catch (error) {
    await tasks?.stop();
    throw error;
  }
}

export function startInlineSchedulerHost(): Promise<WorkerHostHandle | null> {
  return startSchedulerWorkerHost({ initializeRuntime: false, mode: "inline" });
}
