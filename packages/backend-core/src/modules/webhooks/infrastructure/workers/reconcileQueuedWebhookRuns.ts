import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import { WebhookAppService } from "../../application/services/WebhookAppService.js";
import { WebhookTypes } from "../di/types.js";

export async function reconcileQueuedWebhookRuns(): Promise<void> {
  const container = getActiveContainer();
  const webhookAppService = container.get<WebhookAppService>(
    WebhookTypes.WebhookAppService,
  );
  await webhookAppService.reconcileQueuedRuns();
}
