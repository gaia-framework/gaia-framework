import type { GitHubPullRequestObservation } from '../../../domain/models/GitHubPullRequestObservation.js';
import { inject } from 'inversify';
import { WebhookDeliveryRepository } from '../../../domain/ports/repositories/WebhookDeliveryRepository.js';
import { WebhookTypes } from '../../di/types.js';
import { WebhookDeliveryDao } from '../dao/WebhookDeliveryDao.js';
import { WebhookDelivery } from '../../../domain/models/WebhookDelivery.js';

export class WebhookDeliveryRepositoryImpl implements WebhookDeliveryRepository {
  constructor(@inject(WebhookTypes.WebhookDeliveryDao) private readonly dao: WebhookDeliveryDao) {}

  upsertDelivery(delivery: Partial<WebhookDelivery>, observation?: GitHubPullRequestObservation): Promise<WebhookDelivery> {
    return this.dao.upsertDelivery(delivery, observation);
  }

  getById(id: string): Promise<WebhookDelivery | undefined> {
    return this.dao.getById(id);
  }

  getByProviderAndExternalId(provider: string, externalId: string): Promise<WebhookDelivery | undefined> {
    return this.dao.getByProviderAndExternalId(provider, externalId);
  }

  markQueued(input: Parameters<WebhookDeliveryDao["markQueued"]>[0]): Promise<boolean> {
    return this.dao.markQueued(input);
  }

  claimProcessing(input: Parameters<WebhookDeliveryDao["claimProcessing"]>[0]): Promise<boolean> {
    return this.dao.claimProcessing(input);
  }

  renewProcessing(input: Parameters<WebhookDeliveryDao["renewProcessing"]>[0]): Promise<boolean> {
    return this.dao.renewProcessing(input);
  }

  completeProcessing(input: Parameters<WebhookDeliveryDao["completeProcessing"]>[0]): Promise<boolean> {
    return this.dao.completeProcessing(input);
  }
}
