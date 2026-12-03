import { Container } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { WebhookJobProcessor } from '../jobs/processor/WebhookJobProcessor.js';
import { WebhookJobQueue } from '../jobs/queue/WebhookJobQueue.js';
import { BullMQWebhookJobQueue } from '../jobs/queue/BullMQWebhookJobQueue.js';
import { GithubWebhookService } from '../providers/github/GithubWebhookService.js';
import { InMemoryWebhookJobQueue } from '../jobs/queue/InMemoryWebhookJobQueue.js';
import { WebhookProviderHandler } from '../types.js';
import { GithubWebhookHandler } from '../providers/github/GithubWebhookHandler.js';
import { WebhookController } from '../api/WebhookController.js';
import { WebhookRouter } from '../api/WebhookRouter.js';
import { WebhookTypes } from './types.js';
import { WebhookDeliveryAppService } from '../../application/services/WebhookDeliveryAppService.js';
import { WebhookDeliveryAppServiceImpl } from '../../application/services/WebhookDeliveryAppServiceImpl.js';
import { WebhookDeliveryDao } from '../persistence/dao/WebhookDeliveryDao.js';
import { KnexWebhookDeliveryDao } from '../persistence/dao/knex/KnexWebhookDeliveryDao.js';
import { WebhookDeliveryRepository } from '../../domain/ports/repositories/WebhookDeliveryRepository.js';
import { WebhookDeliveryRepositoryImpl } from '../persistence/repositories/WebhookDeliveryRepositoryImpl.js';
import { WebhookAppService } from '../../application/services/WebhookAppService.js';

export function registerWebhooksModule(container: Container) {
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);

  container.bind<WebhookRouter>(WebhookTypes.WebhookRouter).to(WebhookRouter).inTransientScope();
  container.bind<WebhookController>(WebhookTypes.WebhookController).to(WebhookController).inTransientScope();

  container.bind<WebhookDeliveryAppService>(WebhookTypes.WebhookDeliveryAppService).to(WebhookDeliveryAppServiceImpl).inSingletonScope();
  container.bind<WebhookDeliveryRepository>(WebhookTypes.WebhookDeliveryRepository).to(WebhookDeliveryRepositoryImpl).inSingletonScope();
  container.bind<WebhookAppService>(WebhookTypes.WebhookAppService).to(WebhookAppService).inSingletonScope();
  
  container.bind<WebhookProviderHandler>(WebhookTypes.WebhookProviderHandlers).to(GithubWebhookHandler).inSingletonScope();
  container.bind<WebhookJobProcessor>(WebhookTypes.WebhookJobProcessor).to(WebhookJobProcessor).inSingletonScope();

  if (configService.getBoolean('cache.redis.enabled') && configService.getOptionalString('queues.defaultProvider') === 'bullmq') {
    container.bind<WebhookJobQueue>(WebhookTypes.WebhookJobQueue).to(BullMQWebhookJobQueue).inSingletonScope();
  } else {
    container.bind<WebhookJobQueue>(WebhookTypes.WebhookJobQueue).to(InMemoryWebhookJobQueue).inSingletonScope();
  }

  if (configService.getString('database.type') === 'pg' || configService.getString('database.type') === 'sqlite') {
    container.bind<WebhookDeliveryDao>(WebhookTypes.WebhookDeliveryDao).to(KnexWebhookDeliveryDao).inSingletonScope();
  }
  
  container.bind<GithubWebhookService>(WebhookTypes.GithubWebhookService).to(GithubWebhookService).inSingletonScope();
}