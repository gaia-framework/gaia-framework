import { injectable, inject } from "inversify";
import { WebhookProviderHandler } from "../../types.js";
import { GithubWebhookService } from "./GithubWebhookService.js";
import { WebhookTypes } from "../../di/types.js";

@injectable()
export class GithubWebhookHandler implements WebhookProviderHandler {
  readonly provider = "github";

  constructor(
    @inject(WebhookTypes.GithubWebhookService) private readonly svc: GithubWebhookService
  ) {}

  async handle(event: string, payload: any) {
    await this.svc.handleEvent(event, payload);
  }
}