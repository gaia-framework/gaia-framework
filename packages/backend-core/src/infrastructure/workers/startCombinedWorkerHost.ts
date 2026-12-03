import { combinedWorkerRoles, type CombinedWorkerRole } from "./combinedWorkerRoles.js";
import { startRunsWorkerHost } from "./runs/startRunsWorkerHost.js";
import { startSchedulerWorkerHost } from "../../core/infrastructure/workers/scheduler/startSchedulerWorkerHost.js";
import { startUserEventsWorkerHost } from "../../core/infrastructure/workers/user-events/startUserEventsWorkerHost.js";
import { startWebhookWorkerHost } from "../../modules/webhooks/infrastructure/workers/startWebhookWorkerHost.js";
import { startMaintenanceWorkerHost } from "./maintenance/startMaintenanceWorkerHost.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { startMemoryIndexingWorkerHost } from "./memory/startMemoryIndexingWorkerHost.js";
import { startEmbeddingIndexingWorkerHost } from "./embeddings/startEmbeddingIndexingWorkerHost.js";
import { startConversationRecallIndexingWorkerHost } from "./conversation-recall/startConversationRecallIndexingWorkerHost.js";
import { startCodeReviewWorkerHost } from "./code-review/startCodeReviewWorkerHost.js";
import { startConnectedDeviceEventEvaluationHost } from "../../modules/devices/infrastructure/workers/startConnectedDeviceEventEvaluationHost.js";
import { startConnectedDeviceLivenessHost } from "../../modules/devices/infrastructure/workers/startConnectedDeviceLivenessHost.js";
import { startRealtimeMediaWorkerHost } from "../../modules/realtime-media/infrastructure/workers/startRealtimeMediaWorkerHost.js";

export interface CombinedWorkerHostDependencies {
  startRunsWorkerHost: () => Promise<WorkerHostHandle | null>;
  startSchedulerWorkerHost: () => Promise<WorkerHostHandle | null>;
  startUserEventsWorkerHost: () => Promise<WorkerHostHandle | null>;
  startWebhookWorkerHost: () => Promise<WorkerHostHandle | null>;
  startMaintenanceWorkerHost: () => Promise<WorkerHostHandle | null>;
  startMemoryIndexingWorkerHost: () => Promise<WorkerHostHandle | null>;
  startEmbeddingIndexingWorkerHost: () => Promise<WorkerHostHandle | null>;
  startConversationRecallIndexingWorkerHost: () => Promise<WorkerHostHandle | null>;
  startCodeReviewWorkerHost: () => Promise<WorkerHostHandle | null>;
  startConnectedDeviceEventEvaluationHost: () => Promise<WorkerHostHandle | null>;
  startConnectedDeviceLivenessHost: () => Promise<WorkerHostHandle | null>;
  startRealtimeMediaWorkerHost?: () => Promise<WorkerHostHandle | null>;
}

export function createCombinedWorkerHostStarter(
  dependencies: CombinedWorkerHostDependencies = {
    startRunsWorkerHost,
    startSchedulerWorkerHost,
    startUserEventsWorkerHost,
    startWebhookWorkerHost,
    startMaintenanceWorkerHost,
    startMemoryIndexingWorkerHost,
    startEmbeddingIndexingWorkerHost,
    startConversationRecallIndexingWorkerHost,
    startCodeReviewWorkerHost,
    startConnectedDeviceEventEvaluationHost,
    startConnectedDeviceLivenessHost,
    startRealtimeMediaWorkerHost,
  },
) {
  const starters = {
    "runs": dependencies.startRunsWorkerHost,
    "scheduler": dependencies.startSchedulerWorkerHost,
    "user-events": dependencies.startUserEventsWorkerHost,
    "webhooks": dependencies.startWebhookWorkerHost,
    "maintenance": dependencies.startMaintenanceWorkerHost,
    "memory-indexing": dependencies.startMemoryIndexingWorkerHost,
    "embedding-indexing": dependencies.startEmbeddingIndexingWorkerHost,
    "conversation-recall-indexing": dependencies.startConversationRecallIndexingWorkerHost,
    "code-review": dependencies.startCodeReviewWorkerHost,
    "device-events": dependencies.startConnectedDeviceEventEvaluationHost,
    "device-liveness": dependencies.startConnectedDeviceLivenessHost,
    "realtime-media": dependencies.startRealtimeMediaWorkerHost,
  } satisfies Record<CombinedWorkerRole, (() => Promise<WorkerHostHandle | null>) | undefined>;

  return async function startCombinedWorkerHost(selection?: readonly CombinedWorkerRole[]) {
    const handles: WorkerHostHandle[] = [];
    const roleStatus: Record<string, "started" | "disabled"> = {};
    const stop = async () => {
      await Promise.allSettled(handles.map(async host => host.stop()));
    };

    try {
      for (const role of selection ?? combinedWorkerRoles) {
        const host = await starters[role]?.(); // NOSONAR -- Stop starting roles at the first failure so cleanup owns every active handle.
        roleStatus[role] = host ? "started" : "disabled";
        if (host) handles.push(host);
      }
    } catch (error) {
      await stop();
      throw error;
    }

    if (selection === undefined && !handles.length) return null;
    return { stop, roleStatus };
  };
}

export const startCombinedWorkerHost = createCombinedWorkerHostStarter();
