import express, { Router } from "express";
import crypto from 'node:crypto';
import { UsersController } from "../controllers/UsersController.js";
import { inject, injectable, optional } from "inversify";
import { AuthMiddleware } from "../../../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import UserTypes from "../../../di/types.js";
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';
import { SecurityEventService } from '../../../../../../core/domain/ports/services/security/SecurityEventService.js';
import { NextFunction, Request, Response } from 'express';
import { ipKeyGenerator, Options } from 'express-rate-limit';
import { createGaiaRateLimiter } from '../../../../../../infrastructure/server/rateLimiting/createGaiaRateLimiter.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { RateLimitStoreFactory } from '../../../../../../shared/http/RateLimitStoreFactory.js';

const noopMiddleware = (_req: Request, _res: Response, next: NextFunction) => next();

function getRateLimitIpKey(req: Request): string {
  return ipKeyGenerator(req.ip!);
}

@injectable()
export class UsersRouter {
  public router: Router;

  constructor(
    @inject(UserTypes.UsersController) private readonly usersController: UsersController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEventService: SecurityEventService,
    @inject(SharedTypes.RateLimitStoreFactory) @optional()
    private readonly rateLimitStoreFactory?: RateLimitStoreFactory,
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private getRecoverLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.accountRecovery.recoverRateLimitWindowMinutes') ?? 15) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.accountRecovery.recoverRateLimitMaxRequests') ?? 10;

    return createGaiaRateLimiter({
      namespace: "account-recovery",
      failurePolicy: "closed",
      windowMs,
      max,
      standardHeaders: true,
      message: 'Too many recovery attempts. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: null,
          eventType: 'account_recovery_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: { path: req.path },
        });
        this.loggerService.warn(`[RateLimit] Account recovery limit hit for IP: ${req.ip}, path: ${req.path}`);
        res.status(options.statusCode || 429).json({ error: options.message });
      },
    }, this.rateLimitStoreFactory);
  }

  private getRecoveryIssueLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.accountRecovery.issueRateLimitWindowMinutes') ?? 60) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.accountRecovery.issueRateLimitMaxRequests') ?? 5;

    return createGaiaRateLimiter({
      namespace: "account-recovery-issue",
      failurePolicy: "closed",
      windowMs,
      max,
      standardHeaders: true,
      keyGenerator: (req: Request) => `${getRateLimitIpKey(req)}:${(req as any).userId ?? 'anonymous'}`,
      message: 'Too many deletion or recovery email requests. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: (req as any).userId ?? null,
          eventType: 'account_recovery_issue_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: { path: req.path },
        });
        this.loggerService.warn(`[RateLimit] Account recovery issuance limit hit for IP: ${req.ip}, userId: ${(req as any).userId ?? 'anonymous'}`);
        res.status(options.statusCode || 429).json({ error: options.message });
      },
    }, this.rateLimitStoreFactory);
  }

  private getAccountEmailChangeLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.emailChanges.requestRateLimitWindowMinutes') ?? 60) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.emailChanges.requestRateLimitMaxRequests') ?? 5;
    const hmacKey = this.configService.getString('auth.emailConfirmationTokenHmacKey');

    return createGaiaRateLimiter({
      namespace: 'account-email-change',
      failurePolicy: 'closed',
      windowMs,
      max,
      standardHeaders: true,
      keyGenerator: (req: Request) => {
        const email = typeof req.body?.newEmail === 'string' ? req.body.newEmail.trim().toLowerCase() : 'none';
        const emailDigest = crypto.createHmac('sha256', hmacKey).update(email).digest('hex');
        return `${getRateLimitIpKey(req)}:${(req as any).userId ?? 'anonymous'}:${emailDigest}`;
      },
      message: 'Too many account email requests. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: (req as any).userId ?? null,
          eventType: 'account_email_change_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: null,
        });
        this.loggerService.warn('[RateLimit] Account email change limit reached');
        res.status(options.statusCode || 429).json({ error: options.message, code: 'rate_limited' });
      },
    }, this.rateLimitStoreFactory);
  }

  private getAccountAccessRecoveryRequestLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.accountAccessRecovery.requestRateLimitWindowMinutes') ?? 60) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.accountAccessRecovery.requestRateLimitMaxRequests') ?? 5;

    return createGaiaRateLimiter({
      namespace: "account-access-recovery-request",
      failurePolicy: "closed",
      windowMs,
      max,
      standardHeaders: true,
      keyGenerator: getRateLimitIpKey,
      message: 'Too many recovery requests. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: null,
          eventType: 'account_access_recovery_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: { path: req.path },
        });
        res.status(options.statusCode || 429).json({ error: options.message });
      },
    }, this.rateLimitStoreFactory);
  }

  private getAccountAccessRecoveryCompleteLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.accountAccessRecovery.completeRateLimitWindowMinutes') ?? 15) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.accountAccessRecovery.completeRateLimitMaxRequests') ?? 10;

    return createGaiaRateLimiter({
      namespace: "account-access-recovery-complete",
      failurePolicy: "closed",
      windowMs,
      max,
      standardHeaders: true,
      keyGenerator: getRateLimitIpKey,
      message: 'Too many recovery completion attempts. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: null,
          eventType: 'account_access_recovery_complete_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: { path: req.path },
        });
        res.status(options.statusCode || 429).json({ error: options.message });
      },
    }, this.rateLimitStoreFactory);
  }

  private getRecoveryResendLimiter() {
    if (this.configService.getString('nodeEnv') === 'development') {
      return noopMiddleware;
    }

    const windowMs = (this.configService.getOptionalNumber('auth.accountRecovery.issueRateLimitWindowMinutes') ?? 60) * 60 * 1000;
    const max = this.configService.getOptionalNumber('auth.accountRecovery.issueRateLimitMaxRequests') ?? 5;

    return createGaiaRateLimiter({
      namespace: "account-recovery-resend",
      failurePolicy: "closed",
      windowMs,
      max,
      standardHeaders: true,
      keyGenerator: getRateLimitIpKey,
      message: 'Too many recovery email requests. Please try again later.',
      handler: async (req: Request, res: Response, _next: NextFunction, options: Options) => {
        await this.securityEventService.record({
          userId: null,
          eventType: 'account_recovery_issue_rate_limited',
          severity: 'warning',
          outcome: 'blocked',
          ip: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          metadata: { path: req.path },
        });
        this.loggerService.warn(`[RateLimit] Account recovery resend limit hit for IP: ${req.ip}`);
        res.status(options.statusCode || 429).json({ error: options.message });
      },
    }, this.rateLimitStoreFactory);
  }

  private initializeRoutes() {
    this.router.post('/register', async (req, res) => this.usersController.register(req, res));
    this.router.get('/confirm', (req, res) => this.usersController.confirmEmail(req, res));
    this.router.post('/recover', this.getRecoverLimiter(), (req, res) => this.usersController.recoverAccount(req, res));
    this.router.post('/recover/resend', this.getRecoveryResendLimiter(), (req, res) => this.usersController.resendRecoveryEmail(req, res));
    this.router.post('/recover-access/request', this.getAccountAccessRecoveryRequestLimiter(), (req, res) => this.usersController.requestAccountAccessRecovery(req, res));
    this.router.post('/recover-access/status', (req, res) => this.usersController.getAccountAccessRecoveryStatus(req, res));
    this.router.post('/recover-access/complete', this.getAccountAccessRecoveryCompleteLimiter(), (req, res) => this.usersController.completeAccountAccessRecovery(req, res));
    this.router.post('/recover-access/cancel', (req, res) => this.usersController.cancelAccountAccessRecovery(req, res));
    this.router.post('/account-email-change/confirm', this.getRecoverLimiter(), (req, res) => this.usersController.confirmAccountEmailChange(req, res));

    this.router.use(this.authMiddleware.authenticate);

    this.router.get('/me/events', async (req, res) => this.usersController.getMyEvents(req, res));
    this.router.get('/me/preferences/instructions', async (req, res) => this.usersController.getCustomInstructions(req, res));
    this.router.put('/me/preferences/instructions', async (req, res) => this.usersController.replaceCustomInstructions(req, res));
    this.router.get('/me', async (req, res) => this.usersController.getCurrentUser(req, res));
    this.router.get('/me/account-email-change', async (req, res) => this.usersController.getAccountEmailChangeStatus(req, res));
    this.router.post('/me/account-email-change', this.getAccountEmailChangeLimiter(), async (req, res) => this.usersController.requestAccountEmailChange(req, res));
    this.router.post('/me/account-email-change/resend', this.getAccountEmailChangeLimiter(), async (req, res) => this.usersController.resendAccountEmailChange(req, res));
    this.router.delete('/me/account-email-change', async (req, res) => this.usersController.cancelAccountEmailChange(req, res));
    this.router.patch('/me/profile', async (req, res) => this.usersController.updateProfile(req, res));
    this.router.post('/me/password/change', async (req, res) => this.usersController.changePassword(req, res));
    this.router.patch('/me/authenticators/:authenticatorId', async (req, res) => this.usersController.updateAuthenticatorNickname(req, res));
    this.router.post('/me/email-sign-in-method', async (req, res) => this.usersController.addEmailSignInMethod(req, res));
    this.router.delete('/me/identities/:identityId', async (req, res) => this.usersController.unlinkIdentity(req, res));
    this.router.delete('/me/authenticators/:authenticatorId', async (req, res) => this.usersController.revokeAuthenticator(req, res));
    this.router.get('/me/api-keys', async (req, res) => this.usersController.getApiKeys(req, res));
    this.router.post('/me/api-keys', async (req, res) => this.usersController.createApiKey(req, res));
    this.router.delete('/me/api-keys/:keyId', async (req, res) => this.usersController.revokeApiKey(req, res));
    this.router.post('/me/deletion/request', this.getRecoveryIssueLimiter(), async (req, res) => this.usersController.requestAccountDeletion(req, res));
    this.router.get('/me/resolve-duplicate/summary', async (req, res) => this.usersController.getDuplicateAccountSummary(req, res));
    this.router.post('/me/resolve-duplicate', async (req, res) => this.usersController.resolveDuplicateAccount(req, res));
  }
}
