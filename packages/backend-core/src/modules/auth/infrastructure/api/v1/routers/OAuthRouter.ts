import { Router, type Request } from "express";
import { inject, injectable, optional } from "inversify";
import AuthTypes from "../../../di/types.js";
import { OAuthController } from "../controllers/OAuthController.js";
import { AuthMiddleware } from "../../../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import { createGaiaRateLimiter } from '../../../../../../infrastructure/server/rateLimiting/createGaiaRateLimiter.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { RateLimitStoreFactory } from '../../../../../../shared/http/RateLimitStoreFactory.js';

@injectable()
export class OAuthRouter {
  public router: Router;

  constructor(
    @inject(AuthTypes.OAuthController) private readonly oauthController: OAuthController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(SharedTypes.RateLimitStoreFactory) @optional()
    private readonly rateLimitStoreFactory?: RateLimitStoreFactory,
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    const tokenLimiter = createGaiaRateLimiter({
      namespace: 'oauth-token', failurePolicy: 'closed', windowMs: 60_000, max: 30,
      keyGenerator: request => this.oauthRequestKey(request),
      handler: (_, res) => res.status(429).json({ error: 'temporarily_unavailable' }), standardHeaders: true,
    }, this.rateLimitStoreFactory);
    const revocationLimiter = createGaiaRateLimiter({
      namespace: 'oauth-revoke', failurePolicy: 'closed', windowMs: 60_000, max: 30,
      keyGenerator: request => this.oauthRequestKey(request),
      handler: (_, res) => res.status(429).json({ error: 'temporarily_unavailable' }), standardHeaders: true,
    }, this.rateLimitStoreFactory);
    this.router.use((_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      next();
    });
    this.router.get("/authorize", (req, res, next) => this.oauthController.authorize(req, res, next));
    this.router.post(
      "/authorize/complete",
      this.authMiddleware.authenticateHumanSession,
      (req, res, next) => this.oauthController.completeAuthorization(req, res, next),
    );
    this.router.post("/token", tokenLimiter, (req, res, next) => this.oauthController.token(req, res, next));
    this.router.post("/revoke", revocationLimiter, (req, res, next) => this.oauthController.revoke(req, res, next));
    this.router.post(
      '/operation-authorizations',
      this.authMiddleware.authenticateHumanSession,
      (req, res, next) => this.oauthController.startOperationAuthorization(req, res, next),
    );
    this.router.get(
      '/operation-authorizations/:id',
      this.authMiddleware.authenticateHumanSession,
      (req, res, next) => this.oauthController.getOperationAuthorization(req, res, next),
    );
    this.router.post(
      '/operation-authorizations/:id/complete',
      this.authMiddleware.authenticateHumanSession,
      (req, res, next) => this.oauthController.completeOperationAuthorization(req, res, next),
    );
    this.router.post(
      '/operation-authorizations/token',
      (req, res, next) => this.oauthController.exchangeOperationAuthorization(req, res, next),
    );
  }

  private oauthRequestKey(request: Request): string {
    const clientId = typeof request.body?.client_id === 'string' ? request.body.client_id : 'unknown';
    return `${request.ip ?? 'unknown'}:${clientId}`;
  }
}
