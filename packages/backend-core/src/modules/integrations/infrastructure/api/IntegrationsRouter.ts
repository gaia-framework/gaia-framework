import { DeskController } from './DeskController.js';
import { DeskService } from '../../application/services/desk/DeskService.js';
import express, { Request, Response, NextFunction } from 'express';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { IntegrationsController } from './IntegrationsController.js';
import { Options, RateLimitRequestHandler } from 'express-rate-limit';
import { AuthMiddleware } from '../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../index.js';
import { IntegrationTypes } from '../di/types.js';
import { createGaiaRateLimiter } from '../../../../infrastructure/server/rateLimiting/createGaiaRateLimiter.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { RateLimitStoreFactory } from '../../../../shared/http/RateLimitStoreFactory.js';
import { MicrosoftIntegrationsController } from './MicrosoftIntegrationsController.js';
import type { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import type { PersonalMcpAccounts } from '../../../../shared/interfaces/PersonalMcpAccounts.js';
import { PersonalMcpController } from './PersonalMcpController.js';
import { GoogleIntegrationsController } from './GoogleIntegrationsController.js';

@injectable()
export class IntegrationsRouter {
  public router = express.Router();
  private readonly oauthCallbackLimiter: RateLimitRequestHandler;
  private readonly googleMutationLimiter: RateLimitRequestHandler;
  private readonly microsoftMutationLimiter: RateLimitRequestHandler;
  private readonly deleteIntegrationLimiter: RateLimitRequestHandler;
  private readonly setPrimaryLimiter: RateLimitRequestHandler;
  private readonly appCallbackLimiter: RateLimitRequestHandler;

  constructor(
    @inject(IntegrationTypes.IntegrationsController) private readonly integrationsController: IntegrationsController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(SharedTypes.RateLimitStoreFactory) @optional()
    private readonly rateLimitStoreFactory?: RateLimitStoreFactory,
    @inject(IntegrationTypes.GoogleIntegrationsController) @optional()
    private readonly googleController?: GoogleIntegrationsController,
    @inject(IntegrationTypes.MicrosoftIntegrationsController) @optional()
    private readonly microsoftController?: MicrosoftIntegrationsController,
    @inject(SharedTypes.PersonalMcpAccounts) @optional() private readonly personalMcp?: PersonalMcpAccounts,
    @inject(IntegrationTypes.DeskService) @optional() private readonly desk?: DeskService,
  ) {
    this.oauthCallbackLimiter = this.createLimiter(
      "integration-oauth-callback",
      8,
      'Too many OAuth callback requests from this IP, please try again later.',
      'oauthCallbackLimiter',
    );
    this.googleMutationLimiter = this.createLimiter(
      "integration-google-mutation",
      30,
      'Too many Google integration changes from this IP, please try again later.',
      'googleMutationLimiter',
    );
    this.microsoftMutationLimiter = this.createLimiter(
      "integration-microsoft-mutation",
      30,
      'Too many Microsoft integration changes from this IP, please try again later.',
      'microsoftMutationLimiter',
    );
    this.deleteIntegrationLimiter = this.createLimiter(
      "integration-delete",
      8,
      'Too many integration deletions from this IP, please try again later.',
      'deleteIntegrationLimiter',
    );
    this.setPrimaryLimiter = this.createLimiter(
      "integration-set-primary",
      10,
      'Too many primary integration changes from this IP, please try again later.',
      'setPrimaryLimiter',
    );
    this.appCallbackLimiter = this.createLimiter(
      "integration-app-callback",
      8,
      'Too many app install callback requests from this IP, please try again later.',
      'appCallbackLimiter',
    );
    this.initializeRoutes();
  }

  initializeRoutes() {
    const enabledIntegrations: string[] = [];
    if (this.desk) {
      const byOwner = (req: Request) => (req as AuthenticatedRequest).userId!;
      const limiter = this.createLimiter('integration-desk', 90, 'Too many requests. Try again shortly.', 'deskLimiter', byOwner);
      const decisions = this.createLimiter('integration-desk-decisions', 45, 'Too many decisions. Try again shortly.', 'deskDecisions', byOwner);
      const cancellations = this.createLimiter('integration-desk-cancellations', 90, 'Too many cancellations. Try again shortly.', 'deskCancellations', byOwner);
      new DeskController(this.desk).mount(this.router, this.authMiddleware.authenticateHumanSession, limiter,
        (req, res, next) => (req.body?.decision === 'cancel' ? cancellations : decisions)(req, res, next));
    }
    if (this.personalMcp) {
      const controller = new PersonalMcpController(this.personalMcp);
      const byOwner = (req: Request) => (req as AuthenticatedRequest).userId!;
      const endpointLimiter = this.createLimiter("integration-mcp-endpoints", 12, "Too many personal MCP endpoint changes.", "mcpEndpointLimiter", byOwner);
      const startLimiter = this.createLimiter("integration-mcp-start", 8, "Too many MCP connection attempts.", "mcpStartLimiter", byOwner);
      const completeLimiter = this.createLimiter("integration-mcp-complete", 8, "Too many MCP authorization responses.", "mcpCompleteLimiter", byOwner);
      const disconnectLimiter = this.createLimiter("integration-mcp-disconnect", 8, "Too many MCP disconnections.", "mcpDisconnectLimiter", byOwner);
      const appleCallbackLimiter = this.createLimiter("integration-mcp-ios-callback", 8, "Too many MCP provider callbacks.", "mcpAppleCallbackLimiter");
      this.router.get('/mcp/native/ios/callback', appleCallbackLimiter, controller.appleReturn);
      this.router.post('/mcp/servers/:serverId/apple-receipt', this.authMiddleware.authenticateHumanSession, completeLimiter, controller.redeemApple);
      this.router.get('/mcp/endpoints', this.authMiddleware.authenticateHumanSession, controller.custom);
      this.router.post('/mcp/endpoints', this.authMiddleware.authenticateHumanSession, endpointLimiter, controller.save);
      this.router.delete('/mcp/endpoints/:serverId', this.authMiddleware.authenticateHumanSession, endpointLimiter, controller.remove);
      this.router.get('/mcp/servers', this.authMiddleware.authenticateHumanSession, controller.list);
      this.router.post('/mcp/servers/:serverId/connect', this.authMiddleware.authenticateHumanSession, startLimiter, controller.start);
      this.router.post('/mcp/servers/:serverId/complete', this.authMiddleware.authenticateHumanSession, completeLimiter, controller.complete);
      this.router.delete('/mcp/servers/:serverId', this.authMiddleware.authenticateHumanSession, disconnectLimiter, controller.disconnect);
    }
    this.googleController?.mount(
      this.router,
      this.authMiddleware.authenticate,
      this.googleMutationLimiter,
      this.oauthCallbackLimiter
    );
    this.microsoftController?.mount(
      this.router,
      this.authMiddleware.authenticate,
      this.microsoftMutationLimiter,
      this.oauthCallbackLimiter
    );

    this.router.get(
      '/',
      this.authMiddleware.authenticate,
      (req, res) => this.integrationsController.listAvailableIntegrations(req, res)
    );

    this.router.get(
      '/connected',
      this.authMiddleware.authenticate,
      (req, res) => this.integrationsController.listConnectedIntegrations(req, res)
    );

    if (this.configService.getOptionalBoolean('integrations.x.enabled')) {
      this.router.get(
        '/x/oauth/callback',
        this.oauthCallbackLimiter,
        (req, res) => this.integrationsController.handleTwitterOAuthCallback(req, res)
      );
      enabledIntegrations.push('x');
    }

    if (this.configService.getOptionalBoolean('integrations.github.enabled')) {
      this.router.get(
        '/github/oauth/callback',
        this.oauthCallbackLimiter,
        (req, res) => this.integrationsController.handleGithubOAuthCallback(req, res)
      );
      this.router.get(
        '/github/app/setup',
        this.appCallbackLimiter,
        (req, res) => this.integrationsController.handleGithubAppSetupCallback(req, res)
      );

      this.router.get(
        '/github/app/oauth/authorize',
        this.authMiddleware.authenticate,
        this.appCallbackLimiter,
        (req, res) => this.integrationsController.handleGithubAppOAuthAuthorize(req, res)
      )

      this.router.get(
        '/github/app/callback',
        this.appCallbackLimiter,
        (req, res) => this.integrationsController.handleGithubAppOAuthCallback(req, res)
      );

      this.router.post(
        '/github/app/oauth/start',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.startGithubAppOAuthFlow(req, res)
      );

      this.router.get(
        '/github/app/oauth/url',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.getGithubAppOAuthUrl(req, res)
      );

      this.router.get(
        '/github/app/installations/:installationId/repositories',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.listGithubAppRepositories(req, res)
      );

      this.router.get(
        '/github/app/installations',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.listGithubAppInstallations(req, res)
      );

      this.router.post(
        '/github/app/link-installation',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.linkGithubAppInstallation(req, res)
      );


      this.router.get(
        '/github/app/install',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.handleAppInstallation(req, res)
      );

      this.router.post(
        '/github/app/start',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.startAppInstallFlow(req, res)
      );

      this.router.get(
        '/github/app/url',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.getAppInstallUrl(req, res)
      );

      enabledIntegrations.push('github');
    }

    if (this.configService.getOptionalBoolean('integrations.spotify.enabled')) {
      this.router.get(
        '/spotify/oauth/callback',
        this.oauthCallbackLimiter,
        (req, res) => this.integrationsController.handleSpotifyOAuthCallback(req, res)
      );
      enabledIntegrations.push('spotify');
    }

    if (enabledIntegrations.length > 0) {
      this.router.get(
        '/:provider/oauth/authorize',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.startOAuth(req, res)
      );

      this.router.post(
        '/oauth/start',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.startIntegrationFlow(req, res)
      );

      this.router.get(
        '/:provider/oauth/url',
        this.authMiddleware.authenticate,
        (req, res) => this.integrationsController.getProviderOAuthUrl(req, res)
      );

      this.router.delete(
        '/:provider',
        this.authMiddleware.authenticate,
        this.deleteIntegrationLimiter,
        (req, res) => this.integrationsController.deleteIntegration(req, res)
      );

      this.router.patch(
        "/:provider/:accountId/primary",
        this.authMiddleware.authenticate,
        this.setPrimaryLimiter,
        (req, res) => this.integrationsController.setPrimaryIntegration(req, res)
      );
    }
  }

  private readonly rateLimitHandler = (limiterName: string) => (req: Request, res: Response, _: NextFunction, options: Options) => {
    let userId = 'unauthenticated';
    if ('userId' in req && typeof req.userId === 'string') {
      userId = req.userId;
    }
    const provider = req.params?.provider || 'unknown';
    this.loggerService.warn(
      `[RateLimit] (${limiterName}) hit for IP: ${req.ip}, userId: ${userId}, provider: ${provider}, path: ${req.path}`
    );
    res.status(options.statusCode || 429).json({ error: options.message });
  };

  private createLimiter(
    namespace: string,
    max: number,
    message: string,
    limiterName: string,
    keyGenerator?: Options["keyGenerator"],
  ): RateLimitRequestHandler {
    return createGaiaRateLimiter({
      namespace,
      failurePolicy: "closed",
      windowMs: 10 * 60 * 1000,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      message,
      handler: this.rateLimitHandler(limiterName),
      ...(keyGenerator && { keyGenerator }),
    }, this.rateLimitStoreFactory);
  }
}
