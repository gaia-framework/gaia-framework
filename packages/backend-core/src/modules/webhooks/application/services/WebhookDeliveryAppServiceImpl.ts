import type { GitHubPullRequestObservation } from '../../domain/models/GitHubPullRequestObservation.js';
import { injectable, inject } from "inversify";
import { WebhookDeliveryAppService } from "./WebhookDeliveryAppService.js";
import { WebhookTypes } from "../../infrastructure/di/types.js";
import { WebhookDeliveryRepository } from "../../domain/ports/repositories/WebhookDeliveryRepository.js";
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";

@injectable()
export class WebhookDeliveryAppServiceImpl implements WebhookDeliveryAppService {
  constructor(
    @inject(WebhookTypes.WebhookDeliveryRepository) private readonly repo: WebhookDeliveryRepository
  ) {}

  upsertDelivery(delivery: WebhookDelivery, observation?: GitHubPullRequestObservation): Promise<WebhookDelivery> {
    return this.repo.upsertDelivery(delivery, observation);
  }

  getById(id: string): Promise<WebhookDelivery | undefined> {
    return this.repo.getById(id);
  }

  getByProviderAndExternalId(provider: string, externalId: string): Promise<WebhookDelivery | undefined> {
    return this.repo.getByProviderAndExternalId(provider, externalId);
  }

  markQueued(input: Parameters<WebhookDeliveryRepository["markQueued"]>[0]): Promise<boolean> {
    return this.repo.markQueued(input);
  }

  claimProcessing(input: Parameters<WebhookDeliveryRepository["claimProcessing"]>[0]): Promise<boolean> {
    return this.repo.claimProcessing(input);
  }

  renewProcessing(input: Parameters<WebhookDeliveryRepository["renewProcessing"]>[0]): Promise<boolean> {
    return this.repo.renewProcessing(input);
  }

  completeProcessing(input: Parameters<WebhookDeliveryRepository["completeProcessing"]>[0]): Promise<boolean> {
    return this.repo.completeProcessing(input);
  }
}
