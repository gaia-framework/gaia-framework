import { Queue } from "bullmq";
import { inject, injectable, unmanaged } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import {
  RunIntakeDecision,
  RunIntakePolicy,
} from "../../../../domain/services/runs/RunIntakePolicy.js";
import { RunSchedulingPolicy } from "../../../../domain/services/runs/RunSchedulingPolicy.js";
import CoreTypes from "../../../di/types.js";
import { createRedisClient } from "../../../orchestration/bullmq/redis.js";

@injectable()
export class ConfigDrivenRunIntakePolicy implements RunIntakePolicy {
  private readonly maxInteractiveQueueDepthBeforeDefer?: number;
  private readonly maxInteractiveActiveCountBeforeDefer?: number;
  private readonly maxOldestQueuedAgeMsBeforeDefer?: number;
  private interactiveQueue?: Queue<unknown>;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunSchedulingPolicy)
    private readonly runSchedulingPolicy: RunSchedulingPolicy,
    @unmanaged()
    interactiveQueue?: Queue<unknown>,
  ) {
    this.maxInteractiveQueueDepthBeforeDefer = this.normalizeThreshold(
      this.configService.getOptionalNumber(
        "queues.registry.runs.intake.maxInteractiveQueueDepthBeforeDefer",
      ),
    );
    this.maxInteractiveActiveCountBeforeDefer = this.normalizeThreshold(
      this.configService.getOptionalNumber(
        "queues.registry.runs.intake.maxInteractiveActiveCountBeforeDefer",
      ),
    );
    this.maxOldestQueuedAgeMsBeforeDefer = this.normalizeThreshold(
      this.configService.getOptionalNumber(
        "queues.registry.runs.intake.maxOldestQueuedAgeMsBeforeDefer",
      ),
    );
    this.interactiveQueue = interactiveQueue;
  }

  async evaluateInteractiveDispatch(): Promise<RunIntakeDecision> {
    const startedAt = Date.now();
    const target = this.runSchedulingPolicy.resolveDispatch({
      dispatchClass: "interactive",
    });

    if (!this.shouldInspectQueuePressure()) {
      return {
        action: "dispatch",
        dispatchClass: "interactive",
        queueName: target.queueName,
      };
    }

    try {
      const queue = this.getInteractiveQueue();
      const queueInspectionStartedAt = Date.now();
      const counts = await queue.getJobCounts(
        "waiting",
        "prioritized",
        "delayed",
        "active",
      );
      const observedQueueDepth =
        (counts.waiting ?? 0) +
        (counts.prioritized ?? 0) +
        (counts.delayed ?? 0);
      const observedActiveCount = counts.active ?? 0;
      const oldestQueuedLookupStartedAt = Date.now();
      const observedOldestQueuedAgeMs = await this.getOldestQueuedAgeMs(queue);
      const queueInspectionDurationMs = Date.now() - queueInspectionStartedAt;
      const oldestQueuedLookupDurationMs = Date.now() - oldestQueuedLookupStartedAt;
      const thresholdBreaches = [
        this.hasBreachedThreshold(
          observedQueueDepth,
          this.maxInteractiveQueueDepthBeforeDefer,
        ),
        this.hasBreachedThreshold(
          observedActiveCount,
          this.maxInteractiveActiveCountBeforeDefer,
        ),
        this.hasBreachedThreshold(
          observedOldestQueuedAgeMs,
          this.maxOldestQueuedAgeMsBeforeDefer,
        ),
      ].filter(Boolean).length;

      this.loggerService.info("[ConfigDrivenRunIntakePolicy] evaluateInteractiveDispatch timing", {
        queueName: target.queueName,
        observedQueueDepth,
        observedActiveCount,
        observedOldestQueuedAgeMs,
        thresholdBreaches,
        queueInspectionDurationMs,
        oldestQueuedLookupDurationMs,
        durationMs: Date.now() - startedAt,
      });

      if (thresholdBreaches > 0) {
        return {
          action: "defer",
          statusDetail: "queued_backpressure",
          reason: "queue_pressure",
          pressureLevel: thresholdBreaches > 1 ? "critical" : "elevated",
          queueName: target.queueName,
          observedQueueDepth,
          observedActiveCount,
          observedOldestQueuedAgeMs,
        };
      }

      return {
        action: "dispatch",
        dispatchClass: "interactive",
        queueName: target.queueName,
        observedQueueDepth,
        observedActiveCount,
        observedOldestQueuedAgeMs,
      };
    } catch (error: any) {
      this.loggerService.warn("[ConfigDrivenRunIntakePolicy] Queue pressure inspection failed; dispatching immediately", {
        error: error?.message || String(error),
        dispatchClass: "interactive",
        queueName: target.queueName,
      });

      return {
        action: "dispatch",
        dispatchClass: "interactive",
        queueName: target.queueName,
      };
    }
  }

  private shouldInspectQueuePressure(): boolean {
    const hasThresholds =
      this.maxInteractiveQueueDepthBeforeDefer !== undefined ||
      this.maxInteractiveActiveCountBeforeDefer !== undefined ||
      this.maxOldestQueuedAgeMsBeforeDefer !== undefined;
    const queueProvider =
      this.configService.getOptionalString("queues.defaultProvider") ??
      this.configService.getString("queues.defaultProvider");

    return (
      hasThresholds &&
      this.configService.getBoolean("cache.redis.enabled") &&
      queueProvider === "bullmq"
    );
  }

  private getInteractiveQueue(): Queue<unknown> {
    if (this.interactiveQueue) {
      return this.interactiveQueue;
    }

    const target = this.runSchedulingPolicy.resolveDispatch({
      dispatchClass: "interactive",
    });
    const redisConnection = createRedisClient(
      this.configService.getString("cache.redis.url"),
      this.configService.getOptionalString("cache.redis.password"),
      this.configService.getString("cache.redis.mode") || "standalone",
      this.configService.getOptionalString("cache.redis.servername"),
    );

    this.interactiveQueue = new Queue(target.queueName, {
      prefix: target.queuePrefix,
      connection: redisConnection,
    });

    return this.interactiveQueue;
  }

  private async getOldestQueuedAgeMs(queue: Queue<unknown>): Promise<number> {
    const queuedJobs = await queue.getJobs(
      ["waiting", "prioritized", "delayed"],
      0,
      0,
      true,
    );
    const oldestQueuedJob = queuedJobs[0];

    if (!oldestQueuedJob?.timestamp) {
      return 0;
    }

    return Math.max(0, Date.now() - oldestQueuedJob.timestamp);
  }

  private hasBreachedThreshold(value: number, threshold?: number): boolean {
    if (threshold === undefined) {
      return false;
    }

    return value >= threshold;
  }

  private normalizeThreshold(value?: number): number | undefined {
    if (value === undefined || value <= 0) {
      return undefined;
    }

    return Math.floor(value);
  }
}
