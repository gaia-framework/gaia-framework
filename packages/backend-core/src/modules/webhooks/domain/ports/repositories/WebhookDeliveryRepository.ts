import type { GitHubPullRequestObservation } from '../../models/GitHubPullRequestObservation.js';
import { WebhookDelivery } from "../../models/WebhookDelivery.js";

export interface WebhookProcessingAuthorityInput {
  runId: string;
  deliveryId: string;
  attempts: number;
  token: string;
  ownerId: string;
  now: Date;
  leaseExpiresAt: Date;
}

export interface WebhookDeliveryRepository {
  upsertDelivery(delivery: Partial<WebhookDelivery>, observation?: GitHubPullRequestObservation): Promise<WebhookDelivery>;
  getById(id: string): Promise<WebhookDelivery | undefined>;
  getByProviderAndExternalId(provider: string, externalId: string): Promise<WebhookDelivery | undefined>;
  markQueued(input: { runId: string; deliveryId: string; jobId: string; now: Date }): Promise<boolean>;
  claimProcessing(input: WebhookProcessingAuthorityInput): Promise<boolean>;
  renewProcessing(input: Pick<WebhookProcessingAuthorityInput, "runId" | "deliveryId" | "token" | "now" | "leaseExpiresAt">): Promise<boolean>;
  completeProcessing(input: { runId: string; deliveryId: string; token: string; now: Date; runStatus: "succeeded" | "failed"; deliveryStatus: "processed" | "failed"; sanitizedError?: string; attempts: number }): Promise<boolean>;
}
