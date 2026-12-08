import { injectable, inject } from "inversify";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { Response, Request } from "express";
import { Webhooks } from "@octokit/webhooks";
import { ConfigService } from "@gaia-framework/config";
import { WebhookTypes } from "../di/types.js";
import { WebhookAppService } from "../../application/services/WebhookAppService.js";

@injectable()
export class WebhookController {
  private readonly githubWebhooks?: Webhooks;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(WebhookTypes.WebhookAppService) private readonly webhookAppService: WebhookAppService
  ) {
    const githubWebhookSecret = this.configService.getOptionalString('integrations.github.app.webhookSecret');
    const githubIntegrationEnabled = this.configService.getBoolean('integrations.github.enabled');

    if (githubIntegrationEnabled && githubWebhookSecret) {
      this.githubWebhooks = new Webhooks({
        secret: githubWebhookSecret,
      });
    }
  }

  async handleGithubWebhook(req: Request, res: Response) {
    try {
      if (!this.githubWebhooks) {
        this.loggerService.error('GitHub integration not enabled');
        return res.status(400).send('GitHub integration not enabled');
      }

      const event = req.headers['x-github-event'];
      if (!event) {
        this.loggerService.error('Missing GitHub event header');
        return res.status(400).send('Missing GitHub event header');
      }

      const signature = req.headers["x-hub-signature-256"];
      if (!signature || typeof signature !== "string" || !signature.trim()) {
        this.loggerService.error('Missing x-hub-signature-256 header');
        return res.status(400).send('Missing x-hub-signature-256 header');
      }

      const externalId = req.headers["x-github-delivery"];
      if (!externalId || typeof externalId !== "string" || !externalId.trim()) {
        this.loggerService.error('Missing x-github-delivery header');
        return res.status(400).send('Missing x-github-delivery header');
      }

      const bodyStr = req.body.toString('utf8');
      if (!(await this.githubWebhooks.verify(bodyStr, signature))) {
        res.status(401).send("Unauthorized");
        return;
      }

      await this.webhookAppService.processGithubWebhook({
        payload: JSON.parse(bodyStr, preserveGitHubDatabaseId),
        event: event as string,
        externalId: externalId as string
      });

      res.sendStatus(202);
    } catch (error: any) {
      this.loggerService.error('Webhook Error:', error);
      res.status(400).send(`Webhook Error: ${error.message}`);
    }
  }
}

function preserveGitHubDatabaseId(key: string, value: unknown, context?: { source?: string }): unknown {
  if (key !== "id" || typeof value !== "number" || Number.isSafeInteger(value)) return value;
  const token = context?.source;
  return token && /^[1-9]\d*$/.test(token) ? token : value;
}
