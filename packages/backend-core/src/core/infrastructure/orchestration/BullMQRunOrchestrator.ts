import { Queue } from "bullmq";
import { inject, injectable, unmanaged } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { MetricsService } from "../../domain/ports/metrics/MetricsService.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { StartRunInput } from "../../domain/services/runs/RunEngine.js";
import {
  DispatchRunOptions,
  DispatchRunResult,
  RunOrchestrator,
} from "../../domain/services/runs/RunOrchestrator.js";
import {
  RunDispatchClass,
  RunSchedulingPolicy,
  RunWorkerQueueConfig,
} from "../../domain/services/runs/RunSchedulingPolicy.js";
import CoreTypes from "../di/types.js";
import { createRedisClient } from "./bullmq/redis.js";

interface RunJobData {
  payload: StartRunInput;
}

@injectable()
export class BullMQRunOrchestrator implements RunOrchestrator {
  private readonly queuesByClass = new Map<RunDispatchClass, Queue<RunJobData>>();
  private readonly queuesByName = new Map<string, Queue<RunJobData>>();
  private readonly queueConfigsByClass = new Map<RunDispatchClass, RunWorkerQueueConfig>();
  private readonly redisUrl: string;
  private readonly redisPassword?: string;
  private readonly redisMode: string;
  private readonly redisServername?: string;
  private readonly removeOnComplete: number;
  private readonly removeOnFail: number;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.RunSchedulingPolicy)
    private readonly runSchedulingPolicy: RunSchedulingPolicy,
    @unmanaged()
    queues?: Partial<Record<RunDispatchClass, Queue<RunJobData>>>,
  ) {
    this.redisUrl = this.configService.getString("cache.redis.url");
    this.redisPassword = this.configService.getOptionalString(
      "cache.redis.password",
    );
    this.redisMode =
      this.configService.getString("cache.redis.mode") || "standalone";
    this.redisServername = this.configService.getOptionalString(
      "cache.redis.servername",
    );
    this.removeOnComplete =
      this.configService.getOptionalNumber(
        "queues.providers.bullmq.removeOnComplete",
      ) ?? 1000;
    this.removeOnFail =
      this.configService.getOptionalNumber("queues.providers.bullmq.removeOnFail") ??
      1000;

    for (const queueConfig of this.runSchedulingPolicy.listWorkerQueues()) {
      this.queueConfigsByClass.set(queueConfig.dispatchClass, queueConfig);
    }

    if (!queues) {
      return;
    }

    for (const [dispatchClass, queue] of Object.entries(queues) as Array<[
      RunDispatchClass,
      Queue<RunJobData> | undefined,
    ]>) {
      if (!queue) {
        continue;
      }

      this.queuesByClass.set(dispatchClass, queue);
      const queueConfig = this.queueConfigsByClass.get(dispatchClass);
      if (queueConfig) {
        this.queuesByName.set(queueConfig.queueName, queue);
      }
    }
  }

  async dispatchRun(
    input: StartRunInput,
    options?: DispatchRunOptions,
  ): Promise<DispatchRunResult> {
    const startedAt = Date.now();
    const timings: Record<string, number> = {};

    let stepStartedAt = Date.now();
    const target = this.runSchedulingPolicy.resolveDispatch({
      dispatchClass: options?.dispatchClass,
      queuedAt: options?.queuedAt,
    });
    timings.resolveDispatch = Date.now() - stepStartedAt;
    stepStartedAt = Date.now();
    const queue = this.getQueue(target.dispatchClass);
    timings.getQueue = Date.now() - stepStartedAt;

    this.loggerService.info("[BullMQRunOrchestrator] Enqueuing run", {
      runId: input.runId,
      queueName: target.queueName,
      dispatchClass: target.dispatchClass,
      priority: target.priority ?? null,
      conversationId: input.conversationId,
    });

    stepStartedAt = Date.now();
    const existingJob = await this.findExistingJob(input.runId);
    timings.findExistingJob = Date.now() - stepStartedAt;
    if (existingJob) {
      stepStartedAt = Date.now();
      const reuseResult = await this.handleExistingJob(input.runId, existingJob, target.dispatchClass);
      timings.handleExistingJob = Date.now() - stepStartedAt;
      if (reuseResult) {
        this.loggerService.info("[BullMQRunOrchestrator] dispatchRun timing", {
          runId: input.runId,
          queueName: target.queueName,
          dispatchClass: target.dispatchClass,
          reusedExistingJob: true,
          timings,
          durationMs: Date.now() - startedAt,
        });
        return reuseResult;
      }
    }

    const jobOptions: { jobId: string; priority?: number } = {
      jobId: input.runId,
      ...(target.priority !== undefined ? { priority: target.priority } : {}),
    };

    stepStartedAt = Date.now();
    const job = await queue.add(
      "run",
      { payload: input },
      jobOptions,
    );
    timings.queueAdd = Date.now() - stepStartedAt;

    if (!job?.id) {
      throw new Error("Failed to enqueue run job");
    }

    this.loggerService.info("[BullMQRunOrchestrator] Run enqueued", {
      runId: input.runId,
      queueName: target.queueName,
      dispatchClass: target.dispatchClass,
      jobId: String(job.id),
      priority: target.priority ?? null,
    });

    this.metricsService.incrementCounter("runs_dispatched_total", 1, {
      dispatch_class: target.dispatchClass,
      queue_name: target.queueName,
      dispatch_mode: options?.dispatchClass ?? "interactive",
    });
    stepStartedAt = Date.now();
    await this.recordQueueSnapshot(queue, target.dispatchClass, target.queueName, "enqueue", input.runId);
    timings.recordQueueSnapshot = Date.now() - stepStartedAt;

    this.loggerService.info("[BullMQRunOrchestrator] dispatchRun timing", {
      runId: input.runId,
      queueName: target.queueName,
      dispatchClass: target.dispatchClass,
      reusedExistingJob: false,
      timings,
      durationMs: Date.now() - startedAt,
    });

    return {
      executionId: this.formatExecutionId(
        target.dispatchClass,
        target.queueName,
        String(job.id),
      ),
      queueName: target.queueName,
      dispatchClass: target.dispatchClass,
      priority: target.priority,
    };
  }

  private getQueue(dispatchClass: RunDispatchClass): Queue<RunJobData> {
    const existing = this.queuesByClass.get(dispatchClass);
    if (existing) {
      return existing;
    }

    const queueConfig = this.queueConfigsByClass.get(dispatchClass);
    if (!queueConfig) {
      throw new Error(`No BullMQ queue configured for run dispatch class: ${dispatchClass}`);
    }

    const cachedByName = this.queuesByName.get(queueConfig.queueName);
    if (cachedByName) {
      this.queuesByClass.set(dispatchClass, cachedByName);
      return cachedByName;
    }

    const redisConnection = createRedisClient(
      this.redisUrl,
      this.redisPassword,
      this.redisMode,
      this.redisServername,
    );

    const queue = new Queue<RunJobData>(queueConfig.queueName, {
      prefix: queueConfig.queuePrefix,
      connection: redisConnection,
      defaultJobOptions: {
        removeOnComplete: this.removeOnComplete,
        removeOnFail: this.removeOnFail,
      },
    });

    this.queuesByClass.set(dispatchClass, queue);
    this.queuesByName.set(queueConfig.queueName, queue);

    return queue;
  }

  private async findExistingJob(runId: string): Promise<
    | {
        dispatchClass: RunDispatchClass;
        queueName: string;
        job: Awaited<ReturnType<Queue<RunJobData>["getJob"]>>;
        state: string;
      }
    | undefined
  > {
    for (const queueConfig of this.queueConfigsByClass.values()) {
      const queue = this.getQueue(queueConfig.dispatchClass);
      const job = await queue.getJob(runId);
      if (!job) {
        continue;
      }

      return {
        dispatchClass: queueConfig.dispatchClass,
        queueName: queueConfig.queueName,
        job,
        state: await job.getState(),
      };
    }

    return undefined;
  }

  private async handleExistingJob(
    runId: string,
    existingJob: {
      dispatchClass: RunDispatchClass;
      queueName: string;
      job: Awaited<ReturnType<Queue<RunJobData>["getJob"]>>;
      state: string;
    },
    targetDispatchClass: RunDispatchClass,
  ): Promise<DispatchRunResult | null> {
    const { dispatchClass, queueName, job, state } = existingJob;

    if (["waiting", "delayed", "prioritized", "waiting-children"].includes(state)) {
      if (targetDispatchClass === "recovery" && dispatchClass !== targetDispatchClass) {
        await job?.remove?.();

        this.loggerService.info("[BullMQRunOrchestrator] Migrated queued run to recovery queue", {
          runId,
          fromQueueName: queueName,
          toDispatchClass: targetDispatchClass,
        });

        await this.recordQueueSnapshot(
          this.getQueue(dispatchClass),
          dispatchClass,
          queueName,
          "migration_remove",
          runId,
        );

        return null;
      }

      this.loggerService.info("[BullMQRunOrchestrator] Reusing existing run job", {
        runId,
        queueName,
        dispatchClass,
        jobId: String(job?.id),
        state,
      });

      return {
        executionId: this.formatExecutionId(dispatchClass, queueName, String(job?.id)),
        queueName,
        dispatchClass,
      };
    }

    if (state === "active") {
      if (targetDispatchClass === "recovery" && dispatchClass !== targetDispatchClass) {
        this.loggerService.warn("[BullMQRunOrchestrator] Active stale job exists in another queue; enqueuing recovery job anyway", {
          runId,
          existingQueueName: queueName,
          existingDispatchClass: dispatchClass,
          targetDispatchClass,
        });
        return null;
      }

      this.loggerService.info("[BullMQRunOrchestrator] Reusing active run job", {
        runId,
        queueName,
        dispatchClass,
        jobId: String(job?.id),
      });

      return {
        executionId: this.formatExecutionId(dispatchClass, queueName, String(job?.id)),
        queueName,
        dispatchClass,
      };
    }

    if (state === "failed") {
      if (targetDispatchClass === "recovery" && dispatchClass !== targetDispatchClass) {
        await job?.remove?.();
        return null;
      }

      await job?.retry?.();

      this.loggerService.info("[BullMQRunOrchestrator] Retrying failed run job", {
        runId,
        queueName,
        dispatchClass,
        jobId: String(job?.id),
      });

      this.metricsService.incrementCounter("runs_retried_total", 1, {
        dispatch_class: dispatchClass,
        queue_name: queueName,
        retry_source: "failed_job_reuse",
      });

      return {
        executionId: this.formatExecutionId(dispatchClass, queueName, String(job?.id)),
        queueName,
        dispatchClass,
      };
    }

    if (state === "completed") {
      await job?.remove?.();
      await this.recordQueueSnapshot(
        this.getQueue(dispatchClass),
        dispatchClass,
        queueName,
        "completed_remove",
        runId,
      );
      return null;
    }

    return null;
  }

  private formatExecutionId(
    dispatchClass: RunDispatchClass,
    queueName: string,
    jobId: string,
  ): string {
    return `${dispatchClass}:${queueName}:${jobId}`;
  }

  private async recordQueueSnapshot(
    queue: Queue<RunJobData>,
    dispatchClass: RunDispatchClass,
    queueName: string,
    source: string,
    runId?: string,
  ): Promise<void> {
    try {
      const counts = await queue.getJobCounts("waiting", "prioritized", "delayed", "active");
      const queuedCount =
        (counts.waiting ?? 0) +
        (counts.prioritized ?? 0) +
        (counts.delayed ?? 0);
      const activeCount = counts.active ?? 0;
      const oldestQueuedAgeMs = await this.getOldestQueuedAgeMs(queue);
      const attributes = {
        dispatch_class: dispatchClass,
        queue_name: queueName,
      };

      this.metricsService.setGauge("run_queue_depth", queuedCount, attributes);
      this.metricsService.setGauge("run_active_count", activeCount, attributes);
      this.metricsService.setGauge("run_oldest_queued_age_ms", oldestQueuedAgeMs, attributes);

      this.loggerService.debug("[BullMQRunOrchestrator] Queue snapshot recorded", {
        source,
        runId: runId ?? null,
        dispatchClass,
        queueName,
        queuedCount,
        activeCount,
        oldestQueuedAgeMs,
      });
    } catch (error: any) {
      this.loggerService.warn("[BullMQRunOrchestrator] Failed to record queue snapshot", {
        source,
        runId: runId ?? null,
        dispatchClass,
        queueName,
        error: error?.message || String(error),
      });
    }
  }

  private async getOldestQueuedAgeMs(queue: Queue<RunJobData>): Promise<number> {
    const jobs = await queue.getJobs(["waiting", "prioritized", "delayed"], 0, 0, true);
    const oldestJob = jobs[0];

    if (!oldestJob?.timestamp) {
      return 0;
    }

    return Math.max(0, Date.now() - oldestJob.timestamp);
  }
}
