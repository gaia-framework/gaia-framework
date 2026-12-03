import { Worker } from 'bullmq';
import { WebhookJobProcessor } from '../jobs/processor/WebhookJobProcessor.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { ExecutionRunAppService } from '../../../executions/application/services/ExecutionRunAppService.js';
import { WebhookDeliveryAppService } from '../../application/services/WebhookDeliveryAppService.js';
import { BlobStorageService } from '../../../../core/domain/ports/services/storage/BlobStorageService.js';
import { runWebhookJob } from '../runner/runner.js';

export function startWebhookWorker(
  webhookJobProcessor: WebhookJobProcessor,
  redisClient: any,
  loggerService: LoggerService,
  executionRunAppService: ExecutionRunAppService,
  webhookDeliveryAppService: WebhookDeliveryAppService,
  blobStorageService: BlobStorageService,
  queueName: string,
  queuePrefix: string,
  abortSignal?: AbortSignal,
) {
  const worker = new Worker(queueName, async job => {

    await runWebhookJob(
      job.data?.payload,
      {
        loggerService,
        executionRunAppService,
        webhookDeliveryAppService,
        blobStorageService,
        webhookJobProcessor,
        attempts: job.attemptsStarted,
        jobId: job.id,
        abortSignal,
      }
    );
  }, {
    connection: redisClient,
    prefix: queuePrefix
  });

  worker.on('failed', (job, err) => {
    loggerService.error(`Webhook job failed: ${job?.id}`, err);
  });

  worker.on('ready', () => {
    loggerService.info('Webhook worker started and connected to Redis!');
  });

  worker.on('completed', job => {
    loggerService.info(`Completed job ${job.id}`);
  });

  worker.on('closed', () => {
    loggerService.info('Webhook worker has shut down.');
  });

  return worker;
}
