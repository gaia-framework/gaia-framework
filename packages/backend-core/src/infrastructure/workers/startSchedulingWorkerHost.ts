import { startSchedulerWorkerHost as startTaskWorker } from "../../core/infrastructure/workers/scheduler/startSchedulerWorkerHost.js";
import { startDelegationHost } from '../../modules/delegation/infrastructure/workers/startDelegationHost.js';
import { startInsightWorkerHost } from "../../modules/proactive-intelligence/infrastructure/workers/startInsightWorkerHost.js";
import { startWatcherWorkerHost } from "../../modules/watchers/infrastructure/workers/startWatcherWorkerHost.js";
import { startWorkflowHost } from "../../modules/workflows/infrastructure/runtime/WorkflowHost.js";
import type { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { getActiveContainer } from "../runtime/runtimeContext.js";

export async function startSchedulerWorkerHost(
  options: { initializeRuntime?: boolean; mode?: "inline" | "dedicated-worker" } = {},
): Promise<WorkerHostHandle | null> {
  const hosts: WorkerHostHandle[] = [];
  try {
    const tasks = await startTaskWorker(options);
    if (tasks) hosts.push(tasks);
    const container = getActiveContainer();
    const mode = options.mode ?? "dedicated-worker";
    for (const start of [startWatcherWorkerHost, startWorkflowHost, startInsightWorkerHost, startDelegationHost]) {
      const host = await start(container, mode);
      if (host) hosts.push(host);
    }
    return hosts.length ? { async stop() { await Promise.all(hosts.map(host => host.stop())); } } : null;
  } catch (error) {
    await Promise.allSettled(hosts.map(host => host.stop()));
    throw error;
  }
}

export function startInlineSchedulerHost(): Promise<WorkerHostHandle | null> {
  return startSchedulerWorkerHost({ initializeRuntime: false, mode: "inline" });
}
