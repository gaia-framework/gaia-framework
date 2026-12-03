import { WorkerHostHandle } from "../workers/WorkerHostHandle.js";
import {
  MaintenanceTask,
  MaintenanceTaskContext,
  MaintenanceTaskTrigger,
} from "./MaintenanceTask.js";

export interface MaintenanceHostLogger {
  info(message: string, ...meta: any[]): void;
  warn(message: string, ...meta: any[]): void;
  error(message: string, ...meta: any[]): void;
  debug(message: string, ...meta: any[]): void;
}

interface StartMaintenanceHostOptions {
  logger: MaintenanceHostLogger;
  tasks: MaintenanceTask[];
  intervalMs: number;
  runOnStartup?: boolean;
  executeTask?: (
    task: MaintenanceTask,
    context: MaintenanceTaskContext,
  ) => Promise<void>;
}

export async function startMaintenanceHost(
  options: StartMaintenanceHostOptions,
): Promise<WorkerHostHandle> {
  const {
    logger,
    tasks,
    intervalMs,
    runOnStartup = true,
    executeTask = async (task, context) => {
      await task.run(context);
    },
  } = options;

  if (intervalMs <= 0) {
    throw new Error("Maintenance intervalMs must be greater than zero");
  }

  const cadences = new Map<number, MaintenanceTask[]>();

  for (const task of tasks) {
    const cadence = task.intervalMs ?? intervalMs;

    if (cadence <= 0)
      throw new Error('Maintenance task intervalMs must be greater than zero');

    cadences.set(cadence, [...(cadences.get(cadence) ?? []), task]);
  }
  if (cadences.size > 1 || cadences.size === 1 && !cadences.has(intervalMs)) {
    const starts = await Promise.allSettled([...cadences].map(([cadence, group]) => startMaintenanceHost({
      ...options,
      intervalMs: cadence,
      tasks: group,
    })));
    const hosts = starts.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const failure = starts.find(result => result.status === 'rejected');

    if (failure?.status === 'rejected') {
      await Promise.all(hosts.map(host => host.stop()));

      throw failure.reason;
    }

    return {
      stop: async () => {
        await Promise.all(hosts.map(host => host.stop()));
      }
    };
  }

  logger.info("[MaintenanceHost] Starting maintenance scheduler", {
    intervalMs,
    runOnStartup,
    taskNames: tasks.map((task) => task.name),
  });

  let stopped = false;
  let cycleInFlight = false;
  let cyclePromise: Promise<void> | undefined;
  let cycleAbortController: AbortController | undefined;
  let timer: NodeJS.Timeout | undefined;

  const runCycle = async (trigger: MaintenanceTaskTrigger) => {
    if (stopped) {
      return;
    }

    if (cycleInFlight) {
      logger.warn(
        "[MaintenanceHost] Skipping maintenance cycle because a previous cycle is still running",
        { trigger },
      );

      return;
    }

    cycleInFlight = true;
    cycleAbortController = new AbortController();
    cyclePromise = (async () => {
      const now = new Date();
      const startedAtMs = Date.now();

      logger.debug("[MaintenanceHost] Starting maintenance cycle", {
        trigger,
        startedAt: now.toISOString(),
        taskCount: tasks.length,
      });

      for (const task of tasks) {
        if (stopped) {
          break;
        }

        await executeTask(task, {
          now,
          trigger,
          abortSignal: cycleAbortController?.signal,
        });
      }

      logger.debug("[MaintenanceHost] Completed maintenance cycle", {
        trigger,
        startedAt: now.toISOString(),
        durationMs: Date.now() - startedAtMs,
        taskCount: tasks.length,
      });
    })().finally(() => {
      cycleInFlight = false;
      cycleAbortController = undefined;
    });

    await cyclePromise;
  };

  if (runOnStartup) {
    await runCycle("startup");
  }

  timer = setInterval(() => {
    void runCycle("interval").catch((error: unknown) => {
      logger.error("[MaintenanceHost] Maintenance cycle failed", {
        trigger: "interval",
        reason: error instanceof Error ? error.name : "UnknownError",
      });
    });
  }, intervalMs);

  return {
    async stop() {
      stopped = true;

      logger.info("[MaintenanceHost] Stopping maintenance scheduler", {
        taskNames: tasks.map((task) => task.name),
      });

      if (timer) {
        clearInterval(timer);
      }

      cycleAbortController?.abort(
        new Error("Maintenance host is shutting down"),
      );

      await cyclePromise?.catch(() => undefined);
    },
  };
}
