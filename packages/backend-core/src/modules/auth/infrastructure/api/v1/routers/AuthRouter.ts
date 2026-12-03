import { WebSocketRenewalController } from '../controllers/WebSocketRenewalController.js';
import { Router, Request, Response, NextFunction } from 'express';
import { AuthController } from '../controllers/AuthController.js';
import { inject, injectable, optional } from 'inversify';
import { AuthMiddleware } from '../../../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { AppleController } from '../controllers/AppleController.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import AuthTypes from '../../../di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { createGaiaRateLimiter } from '../../../../../../infrastructure/server/rateLimiting/createGaiaRateLimiter.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { RateLimitStoreFactory } from '../../../../../../shared/http/RateLimitStoreFactory.js';
import crypto from 'node:crypto';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { GoogleAuthController } from '../controllers/GoogleAuthController.js';

const noopMiddleware = (_req: Request, _res: Response, next: NextFunction) => next();

@injectable()
export class AuthRouter {
  public router: Router;

  constructor(
    @inject(AuthTypes.AuthController) private readonly authController: AuthController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(AuthTypes.AppleController) private readonly appleController: AppleController,
    @inject(AuthTypes.GoogleAuthController) private readonly googleAuthController: GoogleAuthController,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(SharedTypes.RateLimitStoreFactory) @optional()
    private readonly rateLimitStoreFactory?: RateLimitStoreFactory,
    @inject(AuthTypes.WebSocketRenewalController) @optional() private readonly socketRenewal?: WebSocketRenewalController,
  ) {
    this.router = Router();
    this.initializeRoutes();
  }

  private getPasswordResetLimiter() {
    const nodeEnv = this.configService.getString('nodeEnv');

    if (nodeEnv === 'development') {
      return noopMiddleware;
    }

    return createGaiaRateLimiter({
      namespace: "auth-password-reset",
      failurePolicy: "closed",
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 5, // limit each IP to 5 requests per windowMs
      handler: (_, res) => res.status(429).json({ error: 'Too many password reset requests from this IP, please try again later.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getLoginLimiter() {
    const nodeEnv = this.configService.getString('nodeEnv');

    if (nodeEnv === 'development') {
      return noopMiddleware;
    }

    return createGaiaRateLimiter({
      namespace: "auth-login",
      failurePolicy: "closed",
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 10, // limit each IP to 10 requests per windowMs
      handler: (_, res) => res.status(429).json({ error: 'Too many login attempts from this IP, please try again later.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getConfirmLimiter() {
    const nodeEnv = this.configService.getString('nodeEnv');

    if (nodeEnv === 'development') {
      return noopMiddleware;
    }

    return createGaiaRateLimiter({
      namespace: "auth-confirm",
      failurePolicy: "closed",
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 20, // e.g., 20 requests per window
      handler: (_, res) => res.status(429).json({ error: 'Too many confirmation attempts, please try again later.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getLoginAccountLimiter() {
    const nodeEnv = this.configService.getString('nodeEnv');

    if (nodeEnv === 'development')
      return noopMiddleware;

    return createGaiaRateLimiter({
      namespace: 'auth-login-account',
      failurePolicy: 'closed',
      windowMs: 15 * 60 * 1000,
      max: 10,
      keyGenerator: request => {
        const normalizedEmail = typeof request.body?.email === 'string'
          ? request.body.email.trim().toLowerCase()
          : 'unknown';

        return crypto.createHash('sha256').update(normalizedEmail).digest('hex');
      },
      handler: (_, res) => res.status(429).json({ error: 'Too many login attempts. Please try again later.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getSessionMutationLimiter() {
    return createGaiaRateLimiter({
      namespace: 'auth-session-mutation',
      failurePolicy: 'closed',
      windowMs: 60_000,
      max: 30,
      handler: (_, res) => res.status(429).json({ error: 'Too many session requests. Please try again later.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getExternalSessionExchangeServiceLimiter() {
    return createGaiaRateLimiter({
      namespace: 'auth-external-session-exchange-service',
      failurePolicy: 'closed',
      windowMs: 60_000,
      max: 600,
      keyGenerator: (request: Request) => (request as AuthenticatedRequest).apiKeyId ?? 'unknown',
      handler: (_, res) => res.status(429).json({ error: 'Too many external session exchange requests.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private getExternalSessionExchangeIdentityLimiter() {
    return createGaiaRateLimiter({
      namespace: 'auth-external-session-exchange-identity',
      failurePolicy: 'closed',
      windowMs: 60_000,
      max: 30,
      keyGenerator: (request: Request) => {
        const req = request as AuthenticatedRequest;
        const provider = typeof request.body?.provider === 'string' ? request.body.provider : 'invalid';
        const providerUserId = typeof request.body?.providerUserId === 'string' ? request.body.providerUserId : 'invalid';
        const identityHash = crypto.createHash('sha256').update(`${provider}:${providerUserId}`).digest('hex');

        return `${req.apiKeyId ?? 'unknown'}:${identityHash}`;
      },
      handler: (_, res) => res.status(429).json({ error: 'Too many external session exchange requests.' }),
      standardHeaders: true,
    }, this.rateLimitStoreFactory);
  }

  private initializeRoutes() {
    this.router.use((_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      next();
    });
    this.router.get('/capabilities', (req, res) => this.googleAuthController.capabilities(req, res));

    const authenticateGooglePurpose = (req: Request, res: Response, next: NextFunction) => {
      if (req.body?.purpose === 'login')
        return next();

      return this.authMiddleware.authenticateHumanSession(req, res, next);
    };

    this.router.post('/google/challenges', this.getLoginLimiter(), authenticateGooglePurpose, (req, res) => this.googleAuthController.createChallenge(req, res));
    this.router.post('/google/complete', this.getLoginLimiter(), authenticateGooglePurpose, (req, res) => this.googleAuthController.complete(req, res));
    this.router.post('/google/redirect', this.getLoginLimiter(), (req, res) => this.googleAuthController.completeRedirect(req, res));
    this.router.post('/google/redirect-result', this.getLoginLimiter(), (req, res) => this.googleAuthController.consumeRedirectResult(req, res));
    this.router.post('/google/native-link/complete', this.getLoginLimiter(), this.authMiddleware.authenticateHumanSession, (req, res) => this.googleAuthController.completeNativeLink(req, res));
    this.router.post('/google/hosted-link/complete', this.getLoginLimiter(), (req, res) => this.googleAuthController.completeHostedLink(req, res));

    if (this.configService.getBoolean('gaiaAuthAppleEnabled')) {
      this.router.post('/apple', this.getLoginLimiter(), (req, res) => this.appleController.signInWithApple(req, res));
      this.router.post('/apple/native-link/complete', this.getLoginLimiter(), this.authMiddleware.authenticateHumanSession, (req, res) => this.appleController.completeNativeLink(req, res));
      this.router.get('/apple/authorize', this.getLoginLimiter(), (req, res) => this.appleController.authorizeApple(req, res));
      this.router.post('/apple/callback', this.getLoginLimiter(), (req, res) => this.appleController.handleCallback(req, res));
    }

    if (this.configService.getBoolean('gaiaAuthAzureEnabled')) {
      this.router.get('/verify', this.authMiddleware.authenticateMsEntra, (req, res) => this.authController.authenticateMsEntraUser(req, res));
      this.router.post('/link/msentra/verify', this.authMiddleware.authenticateMsEntra, (req, res) => this.authController.authenticateMsEntraLink(req, res));
      this.router.post('/self-service-verification/msentra/complete', this.authMiddleware.authenticateMsEntra, (req, res) => this.authController.completeMsEntraSelfServiceVerification(req, res));
    }

    if (this.configService.getBoolean('gaiaAuthEmailEnabled')) {
      this.router.post('/login', this.getLoginLimiter(), this.getLoginAccountLimiter(), (req, res) => this.authController.login(req, res));
    }

    this.router.post('/passkeys/login/start', this.getLoginLimiter(), (req, res) => this.authController.startPasskeyLogin(req, res));
    this.router.post('/passkeys/login/complete', this.getLoginLimiter(), (req, res) => this.authController.completePasskeyLogin(req, res));
    this.router.post('/totp/login/complete', this.getLoginLimiter(), (req, res) => this.authController.completeTotpLogin(req, res));

    this.router.post('/logout', this.authMiddleware.authenticateAllowUnavailable, (req, res) => this.authController.logoutUser(req, res));
    this.router.post('/session/refresh', this.getSessionMutationLimiter(), (req, res) => this.authController.refreshBrowserSession(req, res));
    this.router.post('/websocket/renewal', this.getSessionMutationLimiter(), this.authMiddleware.authenticateHumanSession,
      (req, res) => this.socketRenewal ? this.socketRenewal.renew(req, res) : res.status(404).json({ error: 'Socket renewal unavailable' }));
    this.router.get('/session', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.currentSession(req, res));
    this.router.get('/sessions', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.listSessions(req, res));
    this.router.delete('/sessions/:sessionId', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.revokeSession(req, res));
    this.router.post('/sessions/revoke-others', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.revokeOtherSessions(req, res));
    this.router.post('/sessions/revoke-all', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.revokeAllSessions(req, res));
    this.router.get('/confirm', this.getConfirmLimiter(), (req, res) => this.authController.confirmEmail(req, res));

    this.router.post('/forgot-password', this.getPasswordResetLimiter(), (req, res) => this.authController.forgotPassword(req, res));
    this.router.post('/reset-password', this.getPasswordResetLimiter(), (req, res) => this.authController.resetPassword(req, res));
    this.router.post('/self-service-verification/start', this.authMiddleware.authenticate, (req, res) => this.authController.startSelfServiceVerification(req, res));
    this.router.get('/totp/status', this.authMiddleware.authenticate, (req, res) => this.authController.getTotpStatus(req, res));
    this.router.post('/totp/enrollment/start', this.authMiddleware.authenticate, (req, res) => this.authController.startTotpEnrollment(req, res));
    this.router.post('/totp/enrollment/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completeTotpEnrollment(req, res));
    this.router.delete('/totp', this.authMiddleware.authenticate, (req, res) => this.authController.disableTotp(req, res));
    this.router.post('/totp/recovery-codes/regenerate', this.authMiddleware.authenticate, (req, res) => this.authController.regenerateTotpRecoveryCodes(req, res));
    this.router.post('/passkeys/enrollment/start', this.authMiddleware.authenticate, (req, res) => this.authController.startPasskeyEnrollment(req, res));
    this.router.post('/passkeys/enrollment/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completePasskeyEnrollment(req, res));
    this.router.post('/passkeys/account-access/actions', this.authMiddleware.authenticateHumanSession, (req, res) => this.authController.createHostedPasskeyAccountAccess(req, res));
    this.router.post('/passkeys/account-access/start', this.getLoginLimiter(), (req, res) => this.authController.startHostedPasskeyAccountAccess(req, res));
    this.router.post('/passkeys/account-access/complete', this.getLoginLimiter(), (req, res) => this.authController.completeHostedPasskeyAccountAccess(req, res));
    this.router.post('/totp/step-up/start', this.authMiddleware.authenticate, (req, res) => this.authController.startTotpStepUp(req, res));
    this.router.post('/totp/step-up/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completeTotpStepUp(req, res));
    this.router.post('/passkeys/step-up/start', this.authMiddleware.authenticate, (req, res) => this.authController.startPasskeyStepUp(req, res));
    this.router.post('/passkeys/step-up/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completePasskeyStepUp(req, res));
    this.router.post('/link-tokens', this.authMiddleware.authenticate, (req, res) => this.authController.createIdentityLinkToken(req, res));
    this.router.post('/external-session-exchanges',
      this.authMiddleware.authenticateScopedApiKey(['bot:exchange-external-user']),
      this.getExternalSessionExchangeServiceLimiter(),
      this.getExternalSessionExchangeIdentityLimiter(),
      (req, res) => this.authController.exchangeExternalSession(req, res));
    this.router.post('/external-link-tokens',
      this.authMiddleware.authenticateSessionOrScopedApiKey(['bot:create-link-token']),
      (req, res) => this.authController.createExternalIdentityClaimToken(req, res));
    this.router.post('/external-links/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completeExternalIdentityClaim(req, res));
    this.router.post('/external-unlink-tokens',
      this.authMiddleware.authenticateSessionOrScopedApiKey(['bot:create-unlink-token']),
      (req, res) => this.authController.createExternalIdentityUnlinkToken(req, res));
    this.router.post('/external-unlinks/complete', this.authMiddleware.authenticate, (req, res) => this.authController.completeExternalIdentityUnlink(req, res));
    this.router.get('/discord/callback', (req, res) => this.authController.discordLinkCallback(req, res));
    this.router.get('/slack/callback', (req, res) => this.authController.slackLinkCallback(req, res));
    this.router.get('/telegram/callback', (req, res) => this.authController.telegramLinkCallback(req, res));

  }
}
