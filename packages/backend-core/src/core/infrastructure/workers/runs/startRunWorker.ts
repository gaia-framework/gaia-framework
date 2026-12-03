import { DelayedError, Queue, Worker, type Job, type WorkerOptions } from "bullmq";
import { randomUUID } from "node:crypto";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunEngine, StartRunInput } from "../../../domain/services/runs/RunEngine.js";
import { RunProcessingLeaseService } from "../../../domain/services/runs/RunProcessingLeaseService.js";
import { RunDispatchClass } from "../../../domain/services/runs/RunSchedulingPolicy.js";
import { executeWithRunProcessingLease } from "../../orchestration/leases/executeWithRunProcessingLease.js";

interface RunJobData {
  payload: StartRunInput;
}

export type RunWorkerQueueRecoveryTiming = Required<Pick<WorkerOptions, "lockDuration" | "stalledInterval">>;

export function startRunWorker(
  runEngine: RunEngine,
  runProcessingLeaseService: RunProcessingLeaseService,
  redisClient: any,
  loggerService: LoggerService,
  metricsService: MetricsService,
  workerId: string,
  dispatchClass: RunDispatchClass,
  queueName: string,
  queuePrefix: string,
  concurrency: number,
  isExecutionTransportReady: () => boolean,
  queueRecoveryTiming?: RunWorkerQueueRecoveryTiming,
) {
  const queue = new Queue<RunJobData>(queueName, {
    connection: redisClient,
    prefix: queuePrefix,
  });

  const queueAttributes = {
    dispatch_class: dispatchClass,
    queue_name: queueName,
  };
  const workerAttributes = {
    ...queueAttributes,
    worker_id: workerId,
  };

  metricsService.setGauge("run_worker_processes", 1, workerAttributes);
  metricsService.setGauge(
    "run_worker_configured_concurrency",
    concurrency,
    workerAttributes,
  );

  const recordQueueSnapshot = async (source: string, runId?: string) => {
    try {
      const counts = await queue.getJobCounts("waiting", "prioritized", "delayed", "active");
      const queuedCount =
        (counts.waiting ?? 0) +
        (counts.prioritized ?? 0) +
        (counts.delayed ?? 0);
      const activeCount = counts.active ?? 0;
      const jobs = await queue.getJobs(["waiting", "prioritized", "delayed"], 0, 0, true);
      const oldestQueuedAgeMs = jobs[0]?.timestamp
        ? Math.max(0, Date.now() - jobs[0].timestamp)
        : 0;

      metricsService.setGauge("run_queue_depth", queuedCount, queueAttributes);
      metricsService.setGauge("run_active_count", activeCount, queueAttributes);
      metricsService.setGauge("run_oldest_queued_age_ms", oldestQueuedAgeMs, queueAttributes);

      loggerService.debug("[RunWorker] Queue snapshot recorded", {
        source,
        runId: runId ?? null,
        dispatchClass,
        queueName,
        queuedCount,
        activeCount,
        oldestQueuedAgeMs,
      });
    } catch (error: any) {
      loggerService.warn("[RunWorker] Failed to record queue snapshot", {
        source,
        runId: runId ?? null,
        dispatchClass,
        queueName,
        error: error?.message || String(error),
      });
    }
  };

  const worker = new Worker<RunJobData>(
    queueName,
    async (job, token) => {
      const payload = job.data?.payload;

      if (!payload?.runId) {
        throw new Error("Run job payload is missing runId");
      }

      await deferRunJobUntilTransportReady(job, token, isExecutionTransportReady);

      loggerService.info("[RunWorker] Processing run job", {
        runId: payload.runId,
        jobId: job.id,
        attemptsMade: job.attemptsMade,
        workerId,
        dispatchClass,
        queueWaitMs: Math.max(0, Date.now() - job.timestamp),
      });

      metricsService.recordHistogram(
        "run_queue_wait_ms",
        Math.max(0, Date.now() - job.timestamp),
        queueAttributes,
      );
      metricsService.incrementCounter("runs_started_total", 1, queueAttributes);

      if ((job.attemptsMade ?? 0) > 0) {
        metricsService.incrementCounter("runs_retried_total", 1, {
          ...queueAttributes,
          retry_source: "worker_attempt",
        });
      }

      await recordQueueSnapshot("job_start", payload.runId);

      await executeWithRunProcessingLease({
        runId: payload.runId,
        // Concurrent deliveries in one process must not reacquire each other's lease.
        ownerId: `${workerId}:${randomUUID()}`,
        loggerService,
        metricsService,
        runProcessingLeaseService,
        source: "RunWorker",
        metricAttributes: queueAttributes,
        work: async (executionControl) => {
          await runEngine.startRun({
            ...payload,
            executionControl,
          });
        },
      });
    },
    {
      connection: redisClient,
      prefix: queuePrefix,
      concurrency,
      ...(queueRecoveryTiming && {
        lockDuration: queueRecoveryTiming.lockDuration,
        stalledInterval: queueRecoveryTiming.stalledInterval,
      }),
    },
  );

  worker.on("failed", (job, err) => {
    loggerService.error("[RunWorker] Run job failed", {
      jobId: job?.id,
      runId: job?.data?.payload?.runId,
      dispatchClass,
      error: err?.message || String(err),
    });
    void recordQueueSnapshot("job_failed", job?.data?.payload?.runId);
  });

  worker.on("ready", () => {
    loggerService.info("[RunWorker] Run worker started and connected to Redis", {
      dispatchClass,
      queueName,
      queuePrefix,
      concurrency,
    });
    void recordQueueSnapshot("worker_ready");
  });

  worker.on("completed", (job) => {
    loggerService.info("[RunWorker] Completed run job", {
      jobId: job.id,
      runId: job.data?.payload?.runId,
      dispatchClass,
    });
    void recordQueueSnapshot("job_completed", job.data?.payload?.runId);
  });

  worker.on("closed", () => {
    metricsService.setGauge("run_worker_processes", 0, workerAttributes);
    metricsService.setGauge(
      "run_worker_configured_concurrency",
      0,
      workerAttributes,
    );
    loggerService.info("[RunWorker] Run worker has shut down", {
      dispatchClass,
      queueName,
    });
    void queue.close().catch(() => undefined);
  });

  return worker;
}

export async function deferRunJobUntilTransportReady(
  job: Pick<Job, 'moveToDelayed'>,
  token: string | undefined,
  isReady: () => boolean,
): Promise<void> {
  if (isReady()) return;

  // BullMQ's connection can recover before the separate Run event transport.
  // Defer before acquiring execution authority or issuing a provider request.
  await job.moveToDelayed(Date.now() + 1_000, token);

  throw new DelayedError();
}
