import type { GitHubPullRequestObservation } from '../../domain/models/GitHubPullRequestObservation.js';
import { WebhookDelivery } from "../../domain/models/WebhookDelivery.js";
import { WebhookProcessingAuthorityInput } from "../../domain/ports/repositories/WebhookDeliveryRepository.js";
export type { WebhookProcessingAuthorityInput } from "../../domain/ports/repositories/WebhookDeliveryRepository.js";

export interface WebhookDeliveryAppService {
  upsertDelivery(delivery: WebhookDelivery, observation?: GitHubPullRequestObservation): Promise<WebhookDelivery>;
  getById(id:string): Promise<WebhookDelivery | undefined>;
  getByProviderAndExternalId(provider: string, externalId: string): Promise<WebhookDelivery | undefined>;
  markQueued(input: { runId: string; deliveryId: string; jobId: string; now: Date }): Promise<boolean>;
  claimProcessing(input: WebhookProcessingAuthorityInput): Promise<boolean>;
  renewProcessing(input: Pick<WebhookProcessingAuthorityInput, "runId" | "deliveryId" | "token" | "now" | "leaseExpiresAt">): Promise<boolean>;
  completeProcessing(input: {
    runId: string;
    deliveryId: string;
    token: string;
    now: Date;
    runStatus: "succeeded" | "failed";
    deliveryStatus: "processed" | "failed";
    sanitizedError?: string;
    attempts: number;
  }): Promise<boolean>;
}
