import { Queue } from 'bullmq';
import { WebhookJobQueue } from './WebhookJobQueue.js';
import { inject, injectable, unmanaged } from 'inversify';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { createRedisClient } from '../../workers/redis.js';
import { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { WebhookJob } from '../../types.js';

const WEBHOOK_JOB_MAXIMUM_ATTEMPTS = 3;
const WEBHOOK_JOB_RETRY_BACKOFF_MS = 1_000;

@injectable()
export class BullMQWebhookJobQueue implements WebhookJobQueue {
  provider = 'bullmq';
  public name: string;

  private readonly queue: Queue;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @unmanaged() queue?: Queue
  ) {
    const webhookQueueName = this.configService.getOptionalString("queues.registry.webhooks.queueName") || 'webhook-jobs';
    this.name = webhookQueueName;

    if (queue) {
      this.queue = queue;
    } else {
      const redisUrl = this.configService.getString("cache.redis.url");
      const redisPassword = this.configService.getOptionalString("cache.redis.password");
      const redisMode = this.configService.getString("cache.redis.mode") || "standalone";
      const redisServername = this.configService.getOptionalString("cache.redis.servername");

      const webhookQueuePrefix = this.configService.getOptionalString("queues.registry.webhooks.bullmq.prefix") || `bull:{${webhookQueueName}}`;
      const bullMqRemoveOnComplete = this.configService.getOptionalNumber("queues.providers.bullmq.removeOnComplete") ?? 1000;
      const bullMqRemoveOnFail = this.configService.getOptionalNumber("queues.providers.bullmq.removeOnFail") ?? 1000;

      const cluster = createRedisClient(redisUrl, redisPassword, redisMode, redisServername);

      this.queue = new Queue(webhookQueueName, {
        prefix: webhookQueuePrefix,
        connection: cluster,
        defaultJobOptions: {
          removeOnComplete: bullMqRemoveOnComplete,
          removeOnFail: bullMqRemoveOnFail
        }
      });
    }
  }

  async addJob(job: WebhookJob, options?: { jobId?: string }): Promise<string> {
    this.loggerService.info(`Adding job to BullMQ queue: provider=${job.provider} event=${job.event}`);
    if (options?.jobId) {
      const existingJob = await this.queue.getJob(options.jobId);
      if (existingJob && await existingJob.getState() === "failed") {
        await existingJob.remove();
      }
    }

    const bullJob = await this.queue?.add(
      'webhook',
      {
        provider: job.provider,
        event: job.event,
        payload: job.payload,
      },
      {
        ...(options?.jobId ? { jobId: options.jobId } : {}),
        attempts: WEBHOOK_JOB_MAXIMUM_ATTEMPTS,
        backoff: {
          type: "exponential",
          delay: WEBHOOK_JOB_RETRY_BACKOFF_MS,
        },
      },
    );

    if (!bullJob || !bullJob.id) {
      this.loggerService.error('Failed to add job to BullMQ queue');
      throw new Error('Failed to add job to queue');
    }

    return bullJob.id;
  }
}
