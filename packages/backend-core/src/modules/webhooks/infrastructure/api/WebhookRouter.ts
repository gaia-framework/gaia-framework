import { Router } from 'express';
import { inject, injectable } from 'inversify';
import { WebhookController } from './WebhookController.js';
import bodyParser from "body-parser";
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { WebhookTypes } from '../di/types.js';

@injectable()
export class WebhookRouter {
  public router: Router;

  constructor(
    @inject(WebhookTypes.WebhookController) private readonly webhookController: WebhookController,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    if (this.configService.getBoolean('integrations.github.enabled')) {
      this.router.post('/github', bodyParser.raw({ type: 'application/json' }), (req, res) => this.webhookController.handleGithubWebhook(req, res));
    }
  }
}
