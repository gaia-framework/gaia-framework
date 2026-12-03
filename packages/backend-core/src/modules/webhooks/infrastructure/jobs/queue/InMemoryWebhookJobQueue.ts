import { WebhookJobQueue } from './WebhookJobQueue.js';
import { WebhookJobProcessor } from '../processor/WebhookJobProcessor.js';
import { inject, unmanaged } from 'inversify';
import { WebhookJob } from '../../types.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { randomUUID } from "node:crypto";
import { WebhookTypes } from '../../di/types.js';
import { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import { WebhookDeliveryAppService } from '../../../application/services/WebhookDeliveryAppService.js';
import { ExecutionRunAppService } from '../../../../executions/application/services/ExecutionRunAppService.js';
import { BlobStorageService } from '../../../../../core/domain/ports/services/storage/BlobStorageService.js';
import { ExecutionRunTypes } from '../../../../executions/infrastructure/di/types.js';
import { runWebhookJob } from '../../runner/runner.js';
import { ConfigService } from '@gaia-framework/config';

export class InMemoryWebhookJobQueue implements WebhookJobQueue {
  provider = "memory";
  public name: string;

  private readonly queue: Array<WebhookJob & { id: string }> = [];
  private readonly queuedJobIds = new Set<string>();
  private processing = false;

  constructor(
    @inject(WebhookTypes.WebhookJobProcessor) private readonly processor: WebhookJobProcessor,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(WebhookTypes.WebhookDeliveryAppService) private readonly webhookDeliveryAppService: WebhookDeliveryAppService,
    @inject(CoreTypes.BlobStorageService) private readonly blobStorageService: BlobStorageService,
    @inject(ExecutionRunTypes.ExecutionRunAppService) private readonly executionRunAppService: ExecutionRunAppService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @unmanaged() private readonly _runWebhookJob: typeof runWebhookJob = runWebhookJob
  ) {
    const webhookQueueName = this.configService.getOptionalString("queues.registry.webhooks.queueName") || 'webhook-jobs';
    this.name = webhookQueueName;
  }

  async addJob(job: WebhookJob, options?: { jobId?: string }): Promise<string> {
    const id = options?.jobId ?? randomUUID();
    if (this.queuedJobIds.has(id)) {
      return id;
    }
    this.queuedJobIds.add(id);
    this.queue.push({ ...job, id });
    void this.processQueue();
    return id;
  }

  private async processQueue() {
    if (this.processing) return;
    this.processing = true;

    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      try {
        await this._runWebhookJob(
          job.payload,
          {
            loggerService: this.loggerService,
            executionRunAppService: this.executionRunAppService,
            webhookDeliveryAppService: this.webhookDeliveryAppService,
            blobStorageService: this.blobStorageService,
            webhookJobProcessor: this.processor,
            attempts: 0,
            jobId: job.id,
          }
        );
      } catch (err: unknown) {
        this.loggerService.error('InMemoryWebhookJobQueue: Job failed', {
          provider: job.provider,
          event: job.event,
          jobId: job.id,
          error: err instanceof Error ? err.name : "UnknownError",
        });
      } finally {
        this.queuedJobIds.delete(job.id);
      }
    }
    this.processing = false;
  }
}
