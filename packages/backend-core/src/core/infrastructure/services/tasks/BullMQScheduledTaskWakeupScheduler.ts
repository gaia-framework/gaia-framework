import { Queue, Worker } from "bullmq";
import { inject, injectable, unmanaged } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import {
  ScheduledTaskWakeupScheduler,
  ScheduledTaskWakeupTrigger,
} from "../../../domain/ports/services/scheduling/ScheduledTaskWakeupScheduler.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";
import { createRedisClient } from "../../orchestration/bullmq/redis.js";
import { getScheduledTaskBullmqQueueConfig } from "./getScheduledTaskBullmqQueueConfig.js";

interface ScheduledTaskWakeupJobData {
  taskId: string;
  nextTriggerAt: string;
}

type QueueFactory = () => Queue<ScheduledTaskWakeupJobData>;
type WorkerFactory = (
  onWakeup: (trigger: ScheduledTaskWakeupTrigger) => Promise<void>,
) => Worker<ScheduledTaskWakeupJobData>;

@injectable()
export class BullMQScheduledTaskWakeupScheduler implements ScheduledTaskWakeupScheduler {
  private readonly queueConfig;
  private readonly queueFactory: QueueFactory;
  private readonly workerFactory: WorkerFactory;
  private queue?: Queue<ScheduledTaskWakeupJobData>;
  private worker?: Worker<ScheduledTaskWakeupJobData>;
  private readonly connections = new Set<ReturnType<typeof createRedisClient>>();

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @unmanaged() queueFactory?: QueueFactory,
    @unmanaged() workerFactory?: WorkerFactory,
    @unmanaged() queueSuffix?: string,
  ) {
    const config = getScheduledTaskBullmqQueueConfig(configService);
    this.queueConfig = queueSuffix ? { ...config, queueName: config.queueName + queueSuffix } : config;
    this.queueFactory = queueFactory ?? (() => {
      const runtimeOptions = {
        redisUrl: this.configService.getString("cache.redis.url"),
        redisPassword: this.configService.getOptionalString("cache.redis.password"),
        redisMode: this.configService.getString("cache.redis.mode") || "standalone",
        redisServername: this.configService.getOptionalString("cache.redis.servername"),
      };

      return new Queue<ScheduledTaskWakeupJobData>(this.queueConfig.queueName, {
        prefix: this.queueConfig.queuePrefix,
        connection: this.connect(
          runtimeOptions.redisUrl,
          runtimeOptions.redisPassword,
          runtimeOptions.redisMode,
          runtimeOptions.redisServername,
        ),
        defaultJobOptions: {
          removeOnComplete: this.queueConfig.removeOnComplete,
          removeOnFail: this.queueConfig.removeOnFail,
        },
      });
    });
    this.workerFactory = workerFactory ?? ((onWakeup) => {
      const runtimeOptions = {
        redisUrl: this.configService.getString("cache.redis.url"),
        redisPassword: this.configService.getOptionalString("cache.redis.password"),
        redisMode: this.configService.getString("cache.redis.mode") || "standalone",
        redisServername: this.configService.getOptionalString("cache.redis.servername"),
      };

      return new Worker<ScheduledTaskWakeupJobData>(
        this.queueConfig.queueName,
        async (job) => {
          await onWakeup({
            source: "bullmq",
            taskId: job.data.taskId,
            scheduledFor: new Date(job.data.nextTriggerAt),
          });
        },
        {
          prefix: this.queueConfig.queuePrefix,
          connection: this.connect(
            runtimeOptions.redisUrl,
            runtimeOptions.redisPassword,
            runtimeOptions.redisMode,
            runtimeOptions.redisServername,
          ),
          concurrency: this.queueConfig.workerConcurrency,
        },
      );
    });
  }

  private connect(...options: Parameters<typeof createRedisClient>): ReturnType<typeof createRedisClient> {
    const connection = createRedisClient(...options);
    this.connections.add(connection);
    return connection;
  }

  async start(onWakeup: (trigger: ScheduledTaskWakeupTrigger) => Promise<void>): Promise<void> {
    if (!this.worker) {
      this.worker = this.workerFactory(onWakeup);
    }
  }

  async stop(): Promise<void> {
    await Promise.all([
      this.worker?.close?.(),
      this.queue?.close?.(),
    ]);
    this.worker = undefined;
    this.queue = undefined;
    for (const connection of this.connections) connection.disconnect();
    this.connections.clear();
  }

  async upsertTask(task: Pick<TaskDefinition, "id" | "nextTriggerAt">): Promise<void> {
    const queue = this.getQueue();
    const existingJob = await queue.getJob(task.id);
    if (existingJob) {
      try {
        await existingJob.remove();
      } catch (error: any) {
        this.loggerService.warn("[BullMQScheduledTaskWakeupScheduler] Failed to remove existing wakeup job before rescheduling", {
          taskId: task.id,
          error: error?.message || String(error),
        });
      }
    }

    const delay = Math.max(task.nextTriggerAt.getTime() - Date.now(), 0);
    await queue.add(
      "scheduled-task-wakeup",
      {
        taskId: task.id,
        nextTriggerAt: task.nextTriggerAt.toISOString(),
      },
      {
        jobId: task.id,
        delay,
      },
    );

    this.loggerService.debug("[BullMQScheduledTaskWakeupScheduler] Scheduled BullMQ wakeup", {
      taskId: task.id,
      nextTriggerAt: task.nextTriggerAt.toISOString(),
      delay,
    });
  }

  async removeTask(taskId: string): Promise<void> {
    const queue = this.getQueue();
    const existingJob = await queue.getJob(taskId);
    if (!existingJob) {
      return;
    }

    try {
      await existingJob.remove();
    } catch (error: any) {
      this.loggerService.warn("[BullMQScheduledTaskWakeupScheduler] Failed to remove wakeup job", {
        taskId,
        error: error?.message || String(error),
      });
    }
  }

  private getQueue(): Queue<ScheduledTaskWakeupJobData> {
    if (!this.queue) {
      this.queue = this.queueFactory();
    }

    return this.queue;
  }
}
