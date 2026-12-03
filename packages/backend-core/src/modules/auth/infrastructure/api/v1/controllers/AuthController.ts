import { inject, injectable, optional } from "inversify";
import { AuthAppService } from "../../../../application/services/auth/AuthAppService.js";
import { LoggerService } from "../../../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import AuthTypes from "../../../di/types.js";
import { TokenResponse } from "../../../../application/services/auth/AuthAppServiceImpl.js";
import { AllowedUserAppService } from "../../../../application/services/access-control/AllowedUserAppService.js";
import { LoginRequestSchema } from "../requests/LoginRequestSchema.js";
import { CreateIdentityLinkTokenRequestSchema } from "../requests/CreateIdentityLinkTokenRequestSchema.js";
import { CompleteMsEntraLinkRequestSchema } from "../requests/CompleteMsEntraLinkRequestSchema.js";
import { CreateExternalIdentityClaimTokenRequestSchema } from "../requests/CreateExternalIdentityClaimTokenRequestSchema.js";
import { CompleteExternalIdentityClaimRequestSchema } from "../requests/CompleteExternalIdentityClaimRequestSchema.js";
import { CreateExternalIdentityUnlinkTokenRequestSchema } from "../requests/CreateExternalIdentityUnlinkTokenRequestSchema.js";
import { CompleteExternalIdentityUnlinkRequestSchema } from "../requests/CompleteExternalIdentityUnlinkRequestSchema.js";
import { LoginDto } from "../../../../application/dtos/requests/LoginDto.js";
import { Response, Request } from "express";
import { AuthenticatedRequest } from "../../../../../../main.js";
import { isAllowedUser } from "../../../../application/utils/checkAllowedUser.js";
import type { z } from 'zod';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { ConfigService } from '@gaia-framework/config';
import { AuthTokenAppService } from '../../../../application/services/tokens/AuthTokenAppService.js';
import {
  TurnstileChallengeRequiredDetails,
  TurnstileProtectionService,
} from '../../../../../../core/domain/ports/services/security/TurnstileProtectionService.js';
import { AssuranceEvaluationService } from '../../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import { deriveAssurancePrincipalClass } from '../../../../../../core/domain/models/Assurance.js';
import { AuthLoginResponse } from '../../../../application/services/auth/AuthAppService.js';
import crypto from 'node:crypto';
import type { ExternalSessionExchangeService } from '../../../../application/services/external-sessions/ExternalSessionExchangeService.js';
import { ExternalSessionExchangeRequestSchema } from '../requests/ExternalSessionExchangeRequestSchema.js';
import { BrowserSessionCookieService } from '../services/BrowserSessionCookieService.js';
import type { AuthorizationSessionService } from '../../../../application/services/sessions/AuthorizationSessionService.js';

import {
  StartSelfServiceVerificationRequestSchema,
  CompleteSelfServiceVerificationRequestSchema,
  StartPasskeyEnrollmentRequestSchema,
  CompletePasskeyEnrollmentRequestSchema,
  CreateHostedPasskeyAccountAccessRequestSchema,
  StartHostedPasskeyAccountAccessRequestSchema,
  CompleteHostedPasskeyAccountAccessRequestSchema,
  ExternalIdentityLinkCallbackStateSchema,
  StartPasskeyStepUpRequestSchema,
  CompletePasskeyStepUpRequestSchema,
  DisableTotpRequestSchema,
  RegenerateTotpRecoveryCodesRequestSchema,
  StartPasskeyLoginRequestSchema,
  CompletePasskeyLoginRequestSchema,
  CompleteTotpLoginRequestSchema,
  CompleteTotpEnrollmentRequestSchema,
  StartTotpStepUpRequestSchema,
  CompleteTotpStepUpRequestSchema,
  ForgotPasswordRequestSchema,
} from '../requests/AuthRequestSchemas.js';

type ExternalIdentityLinkCallbackProvider = 'discord' | 'slack' | 'telegram';

const EXTERNAL_IDENTITY_LINK_PROVIDER_LABELS: Record<ExternalIdentityLinkCallbackProvider, string> = {
  discord: 'Discord',
  slack: 'Slack',
  telegram: 'Telegram',
};

const EXTERNAL_IDENTITY_LINK_CANCELLATION_ERRORS = new Set([
  'access_denied',
  'cancelled',
  'user_cancelled',
  'user_cancelled_authorize',
]);

const FORGOT_PASSWORD_TURNSTILE_ACTION = 'forgot_password';
const FORGOT_PASSWORD_TURNSTILE_ROUTE = 'forgot_password';

@injectable()
export class AuthController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(AuthTypes.AuthAppService) private readonly authAppService: AuthAppService,
    @inject(AuthTypes.AllowedUserAppService) private readonly allowedUserAppService: AllowedUserAppService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.TurnstileProtectionService) private readonly turnstileProtectionService: TurnstileProtectionService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly authorizationSessionService: AuthorizationSessionService,
    @inject(AuthTypes.BrowserSessionCookieService) private readonly browserSessionCookies: BrowserSessionCookieService,
    @inject(AuthTypes.ExternalSessionExchangeService) @optional() private readonly externalSessionExchangeService?: ExternalSessionExchangeService,
  ) {
    this.turnstileProtectionService.initializeRouteMetrics(
      FORGOT_PASSWORD_TURNSTILE_ROUTE,
      FORGOT_PASSWORD_TURNSTILE_ACTION,
    );
  }

  public async login(req: Request, res: Response) {
    const parseResult = LoginRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    const { email, password } = parseResult.data as LoginDto;

    if (email && password) {
      this.loggerService.info('Received email login request', { category: 'email_login' });
      const allowed = await isAllowedUser(this.allowedUserAppService, email, this.configService);
      if (!allowed) {
        this.loggerService.warn('Email login rejected', { category: 'account_not_allowed' });
        res.status(401).json({ error: 'Unauthorized email' });
        return;
      }

      try {
        const result = await this.authAppService.loginByEmail(email, password, {
          ip: req.ip || 'unknown',
          userAgent: req.headers['user-agent'] || 'unknown',
          clientId: this.resolveBrowserClient(req),
        });
        await this.sendLoginResult(req, res, result);
      } catch (error) {
        if (error instanceof AppError) {
          res.status(error.statusCode).json(error.toJSON());
          return;
        }

        this.loggerService.error('Unexpected email login failure', { category: 'internal_error' });
        res.status(500).json({ error: 'Internal Server Error' });
      }
    } else {
      res.status(400).json({ error: 'Bad Request: Missing credentials' });
    }
  }

  private async sendLoginResult(req: Request, res: Response, result: AuthLoginResponse): Promise<void> {
    if ('requiresTotp' in result && result.requiresTotp) {
      res.status(200).json(result);
      return;
    }

    const tokenResult = result as TokenResponse;
    await this.browserSessionCookies.replace(req, res, tokenResult.access_token, tokenResult.refresh_token!);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(200).json({
      session: tokenResult.session,
      expiresIn: tokenResult.expires_in,
      csrfToken: this.browserSessionCookies.createCsrfToken(tokenResult.session.id),
    });
  }

  private resolveBrowserClient(req: Request): 'gaia-web' | 'gaia-admin-web' {
    return req.get('X-GAIA-Client') === 'gaia-admin-web' ? 'gaia-admin-web' : 'gaia-web';
  }

  private isTrustedBrowserRequest(req: Request): boolean {
    const origin = req.get('Origin');
    if (!origin) return false;
    const originAllowed = this.configService.getStringArray('frontendAllowedUrls').some(value => {
      try {
        return new URL(value).origin === origin;
      } catch {
        return false;
      }
    });
    const fetchSite = req.get('Sec-Fetch-Site');
    return originAllowed && (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'same-site');
  }

  public async authenticateMsEntraUser(req: AuthenticatedRequest, res: Response) {
    const principal = req.microsoftPrincipal;
    if (principal) {
      this.loggerService.info('Received Microsoft authentication callback', { category: 'federated_login' });

      const allowed = await isAllowedUser(this.allowedUserAppService, principal.email, this.configService);
      if (!allowed) {
        this.loggerService.warn('Microsoft authentication rejected', { category: 'account_not_allowed' });
        res.status(401).json({ error: 'Unauthorized email' });
        return;
      }

      const tokenInfo = await this.authAppService.loginWithMsEntra(
        principal,
        {
          ip: req.ip || 'unknown',
          userAgent: req.headers['user-agent'] || 'unknown',
          clientId: this.resolveBrowserClient(req),
        },
      );

      await this.sendLoginResult(req, res, tokenInfo);
    } else {
      res.status(401).send('Unauthorized');
    }
  }

  public async logoutUser(req: Request, res: Response) {
    const refreshTokenFromCookie = this.browserSessionCookies.refresh(req);
    const refreshTokenFromBody = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : undefined;
    const refreshToken = refreshTokenFromCookie ?? refreshTokenFromBody;
    if (refreshToken) {
      try {
        await this.authAppService.invalidateRefreshToken(refreshToken);
      } catch {
        this.loggerService.error('Authorization session revocation failed', { category: 'session_store_unavailable' });
        res.status(503).json({ error: 'Authentication service is temporarily unavailable.', code: 'auth_service_unavailable' });
        return;
      }
    }

    this.browserSessionCookies.clear(res);
    res.status(200).json({ message: 'Logged out successfully' });
  }

  public async refreshBrowserSession(req: Request, res: Response): Promise<void> {
    const refreshToken = this.browserSessionCookies.refresh(req);
    const clientId = req.header('X-GAIA-Client');
    if (!refreshToken || (clientId !== 'gaia-web' && clientId !== 'gaia-admin-web') || !this.isTrustedBrowserRequest(req)) {
      res.status(401).json({ error: 'invalid_session', code: 'invalid_session' });
      return;
    }
    try {
      const result = await this.authorizationSessionService.rotate(refreshToken, clientId, {
        ip: req.ip || 'unknown', userAgent: req.headers['user-agent'] || 'unknown',
      });
      this.browserSessionCookies.set(res, result.access_token, result.refresh_token);
      res.setHeader('Cache-Control', 'no-store'); res.setHeader('Pragma', 'no-cache');
      res.status(200).json({ session: result.session, expiresIn: result.expires_in, csrfToken: this.browserSessionCookies.createCsrfToken(result.session.id) });
    } catch (error) {
      if (error instanceof AppError && error.code === 'invalid_grant') {
        this.browserSessionCookies.clear(res);
        res.status(401).json({ error: 'invalid_session', code: 'invalid_session' });
        return;
      }
      this.loggerService.error('Browser session refresh failed', { category: 'session_store_unavailable' });
      res.status(503).json({ error: 'Authentication service is temporarily unavailable.', code: 'auth_service_unavailable' });
    }
  }

  public async listSessions(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) { res.status(401).json({ error: 'Unauthorized' }); return; }
    res.status(200).json({ sessions: await this.authorizationSessionService.list(req.userId, req.sessionId) });
  }

  public async currentSession(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.user || !req.userId || !req.sessionId) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const session = await this.authorizationSessionService.getCurrent(req.userId, req.sessionId, req.user.authSessionVersion ?? 0);
    if (!session) { res.status(401).json({ error: 'invalid_session' }); return; }
    const expiresIn = req.accessExpiresAt
      ? Math.max(0, Math.floor((req.accessExpiresAt.getTime() - Date.now()) / 1000))
      : undefined;
    res.status(200).json({ session, expiresIn, csrfToken: this.browserSessionCookies.createCsrfToken(session.id) });
  }

  public async revokeSession(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    const revoked = await this.authorizationSessionService.revoke(req.userId, sessionId, 'user_revoked');
    res.status(revoked ? 204 : 404).end();
  }

  public async revokeOtherSessions(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId || !req.sessionId) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const revoked = await this.authorizationSessionService.revokeOthers(req.userId, req.sessionId, 'user_revoked_others');
    res.status(200).json({ revoked });
  }

  public async revokeAllSessions(req: AuthenticatedRequest, res: Response): Promise<void> {
    if (!req.userId || req.sessionLevel !== 'elevated' && req.sessionLevel !== 'phishing_resistant') {
      res.status(403).json({ error: 'step_up_required', code: 'assurance_required' }); return;
    }
    const revoked = await this.authorizationSessionService.revokeAll(req.userId, 'user_revoked_all');
    this.browserSessionCookies.clear(res);
    res.status(200).json({ revoked });
  }

  public async exchangeExternalSession(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = ExternalSessionExchangeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }
    if (!req.user || !req.apiKeyId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      if (!this.externalSessionExchangeService) throw new Error('External session exchange is unavailable');
      const result = await this.externalSessionExchangeService.exchange({
        actor: req.user,
        actorApiKeyId: req.apiKeyId,
        provider: parsed.data.provider,
        providerUserId: parsed.data.providerUserId,
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError && error.code === 'bot_service_authorization_required') {
        res.status(error.statusCode).json({
          ...error.toJSON(),
          retryable: false,
        });
        return;
      }
      throw error;
    }
  }

  public async confirmEmail(req: any, res: Response) {
    const { token } = req.query;
    this.loggerService.info('Received request to confirm email');

    try {
      await this.authAppService.confirmEmail(token);
      res.send(`
        <html>
          <head>
            <title>Email Confirmed</title>
          </head>
          <body>
            <h1>Email confirmed successfully</h1>
            <p>Please close this window and return to the Sign In page to try logging in.</p>
          </body>
        </html>
      `);
    } catch {
      this.loggerService.warn('Email confirmation rejected', { category: 'invalid_confirmation' });
      res.status(400).json({ error: 'The confirmation link is invalid or expired.' });
    }
  }

  public async forgotPassword(req: Request, res: Response) {
    const parseResult = ForgotPasswordRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: 'Bad Request: Missing email' });
      return;
    }

    const { email, turnstileToken } = parseResult.data;
    const ip = req.ip || "unknown";
    const userAgent = req.headers['user-agent'] || "unknown";

    this.loggerService.info('Password reset requested', { category: 'password_reset_requested' });

    const protectionResult = await this.turnstileProtectionService.enforceIfNeeded({
      ip,
      userAgent,
      turnstileToken,
      requestEventType: 'forgot_password_public_request',
      requiredEventType: 'forgot_password_turnstile_required',
      failedEventType: 'forgot_password_turnstile_failed',
      succeededEventType: 'forgot_password_turnstile_succeeded',
      threshold: this.configService.getOptionalNumber('auth.turnstile.forgotPasswordMaxRequestsBeforeChallenge') ?? 3,
      route: FORGOT_PASSWORD_TURNSTILE_ROUTE,
      action: FORGOT_PASSWORD_TURNSTILE_ACTION,
      message: 'Additional verification is required before another password reset email can be sent.',
    });
    if (!protectionResult.allowed) {
      this.sendTurnstileRequired(res, protectionResult.message, protectionResult.details);
      return;
    }

    try {
      await this.authAppService.sendPasswordResetEmail(email, ip, userAgent);
      res.status(200).json({ message: 'If an account with that email exists, a password reset link has been sent.' });
    } catch (error) {
      if (error instanceof AppError && error.code === 'delivery_unavailable') {
        res.status(503).json(error.toJSON());
        return;
      }
      this.loggerService.error('Password reset request failed', { category: 'password_reset_failed' });
      res.status(500).json({ error: 'An error occurred while sending the password reset email.' });
    }
  }

  private sendTurnstileRequired(
    res: Response,
    message: string,
    details: TurnstileChallengeRequiredDetails,
  ) {
    res.status(403).json(new AppError(403, message, {
      code: 'turnstile_required',
      details,
    }).toJSON());
  }

  public async resetPassword(req: Request, res: Response) {
    try {
      const { token, password } = req.body;
      const ip = req.ip || "unknown";
      const userAgent = req.headers['user-agent'] || "unknown";
      this.loggerService.info('Password reset completion requested', { category: 'password_reset_completion' });

      if (!token || !password) {
        res.status(400).json({ error: 'Missing token or password' });
        return;
      }

      await this.authAppService.resetPassword(token, password, ip, userAgent);
      res.status(200).json({ message: 'Password has been reset successfully' });
    } catch {
      this.loggerService.warn('Password reset completion rejected', { category: 'invalid_password_reset' });
      res.status(400).json({ error: 'Invalid or expired token, or password reset failed.' });
    }
  }

  public async startSelfServiceVerification(req: AuthenticatedRequest, res: Response) {
    const parseResult = StartSelfServiceVerificationRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.startSelfServiceVerification({
        actorUserId: req.userId,
        provider: parseResult.data.provider,
        redirectUri: parseResult.data.redirectUri,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeMsEntraSelfServiceVerification(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteSelfServiceVerificationRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const principal = req.microsoftPrincipal;
    if (!principal) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.completeMsEntraSelfServiceVerification(
        parseResult.data.challengeToken,
        principal,
        req.ip || 'unknown',
        req.headers['user-agent'] || 'unknown',
      );

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async startPasskeyEnrollment(req: AuthenticatedRequest, res: Response) {
    const parseResult = StartPasskeyEnrollmentRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!(await this.requireIdentityLinkingAssurance(
      req,
      res,
      'API keys cannot be used to enroll passkeys.',
      'Please sign in again before enrolling a passkey.',
    ))) {
      return;
    }

    try {
      const result = await this.authAppService.startPasskeyEnrollment({
        actorUserId: req.userId,
        nickname: parseResult.data.nickname,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async startPasskeyLogin(req: Request, res: Response) {
    const parseResult = StartPasskeyLoginRequestSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      const result = await this.authAppService.startPasskeyLogin({
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch {
      this.loggerService.warn('Passkey login challenge rejected', { category: 'passkey_login_rejected' });
      res.status(400).json({ error: 'Unable to start passkey sign-in.' });
    }
  }

  public async completePasskeyLogin(req: Request, res: Response) {
    const parseResult = CompletePasskeyLoginRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      const result = await this.authAppService.completePasskeyLogin({
        challengeToken: parseResult.data.challengeToken,
        response: parseResult.data.response,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        clientId: this.resolveBrowserClient(req),
      });

      await this.sendLoginResult(req, res, result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeTotpLogin(req: Request, res: Response) {
    const parseResult = CompleteTotpLoginRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    try {
      const result = await this.authAppService.completeTotpLogin({
        challengeToken: parseResult.data.challengeToken,
        code: parseResult.data.code,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        clientId: this.resolveBrowserClient(req),
      });

      await this.sendLoginResult(req, res, result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async getTotpStatus(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.getTotpStatus(req.userId);
      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async startTotpEnrollment(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!this.requireNonApiKeyAuthenticatedSession(
      req,
      res,
      'API keys cannot be used to enroll authenticator app verification.',
    )) {
      return;
    }

    try {
      const result = await this.authAppService.startTotpEnrollment({
        actorUserId: req.userId,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeTotpEnrollment(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteTotpEnrollmentRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.completeTotpEnrollment({
        actorUserId: req.userId,
        challengeToken: parseResult.data.challengeToken,
        code: parseResult.data.code,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async disableTotp(req: AuthenticatedRequest, res: Response) {
    const parseResult = DisableTotpRequestSchema.safeParse({
      passkeyVerificationToken: req.headers['x-passkey-verification-token'],
    });
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      await this.authAppService.disableTotp({
        actorUserId: req.userId,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: req.satisfiedMethods,
        satisfiedLevels: req.satisfiedLevels,
        passkeyVerificationToken: parseResult.data.passkeyVerificationToken,
      });

      res.status(204).send();
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async regenerateTotpRecoveryCodes(req: AuthenticatedRequest, res: Response) {
    const parseResult = RegenerateTotpRecoveryCodesRequestSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.regenerateTotpRecoveryCodes({
        actorUserId: req.userId,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: req.satisfiedMethods,
        satisfiedLevels: req.satisfiedLevels,
        passkeyVerificationToken: parseResult.data.passkeyVerificationToken,
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completePasskeyEnrollment(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompletePasskeyEnrollmentRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.completePasskeyEnrollment({
        actorUserId: req.userId,
        challengeToken: parseResult.data.challengeToken,
        response: parseResult.data.response,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch {
      this.loggerService.warn('Passkey enrollment rejected', { category: 'passkey_enrollment_rejected' });
      res.status(400).json({ error: 'Unable to complete passkey enrollment.' });
    }
  }

  private requireIdentityLinkingAssurance(
    req: AuthenticatedRequest,
    res: Response,
    apiKeyMessage: string,
    interactiveMessage: string,
    passkeyVerificationToken?: string,
  ): Promise<boolean> {
    const assurance = this.assuranceEvaluationService.evaluate('identity_linking', {
      userId: req.userId,
      principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
      role: req.user?.role,
      userType: req.user?.type,
      authType: req.authType,
      authIssuedAt: req.authIssuedAt,
      sessionLevel: req.sessionLevel,
      satisfiedMethods: req.satisfiedMethods,
      satisfiedLevels: req.satisfiedLevels,
    });

    if (assurance.satisfied) {
      return Promise.resolve(true);
    }

    if (assurance.reason === 'api_key_disallowed') {
      res.status(403).json({
        error: apiKeyMessage,
        code: 'assurance_required',
      });
      return Promise.resolve(false);
    }

    if (passkeyVerificationToken && req.userId) {
      return this.consumeIdentityLinkingPasskeyVerification(req, res, passkeyVerificationToken, interactiveMessage);
    }

    res.status(403).json({
      error: interactiveMessage,
      code: 'assurance_required',
    });
    return Promise.resolve(false);
  }

  private async consumeIdentityLinkingPasskeyVerification(
    req: AuthenticatedRequest,
    res: Response,
    passkeyVerificationToken: string,
    interactiveMessage: string,
  ): Promise<boolean> {
    try {
      const tokenHash = crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey'))
        .update(passkeyVerificationToken)
        .digest();
      const verificationRecord = await this.authTokenAppService.findByTokenHash(tokenHash, 'passkey_step_up_verification');

      if (!verificationRecord
        || verificationRecord.userId !== req.userId
        || verificationRecord.metadata?.requestedAction !== 'identity_linking') {
        throw new AppError(403, interactiveMessage, { code: 'assurance_required' });
      }

      const assurance = this.assuranceEvaluationService.evaluate('identity_linking', {
        userId: req.userId,
        principalClass: req.principalClass ?? deriveAssurancePrincipalClass(req.user),
        role: req.user?.role,
        userType: req.user?.type,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        sessionLevel: req.sessionLevel,
        satisfiedMethods: ['passkey'],
        satisfiedLevels: ['phishing_resistant'],
      });

      if (!assurance.satisfied) {
        throw new AppError(403, interactiveMessage, { code: 'assurance_required' });
      }

      await this.authTokenAppService.markUsed(verificationRecord.id, req.ip || 'unknown', req.headers['user-agent'] || 'unknown');
      return true;
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return false;
      }

      res.status(403).json({ error: interactiveMessage, code: 'assurance_required' });
      return false;
    }
  }

  private requireNonApiKeyAuthenticatedSession(
    req: AuthenticatedRequest,
    res: Response,
    apiKeyMessage: string,
  ): boolean {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return false;
    }

    if (req.authType === 'apiKey') {
      res.status(403).json({
        error: apiKeyMessage,
        code: 'assurance_required',
      });
      return false;
    }

    return true;
  }

  private getRawApiKey(req: Request): string | undefined {
    const xApiKeyHeader = req.headers['x-api-key'];
    const headerApiKey = typeof xApiKeyHeader === 'string' ? xApiKeyHeader.trim() : undefined;
    const bearerToken = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice('Bearer '.length).trim()
      : undefined;

    if (bearerToken?.startsWith('sk-gaia')) {
      return bearerToken;
    }

    if (headerApiKey?.startsWith('sk-gaia')) {
      return headerApiKey;
    }

    return undefined;
  }

  public async startPasskeyStepUp(req: AuthenticatedRequest, res: Response) {
    const parseResult = StartPasskeyStepUpRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.startPasskeyStepUp({
        actorUserId: req.userId,
        action: parseResult.data.action,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async createHostedPasskeyAccountAccess(req: AuthenticatedRequest, res: Response) {
    const parseResult = CreateHostedPasskeyAccountAccessRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }
    if (!req.userId || !req.sessionId || !req.clientId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (parseResult.data.action === 'passkey_enrollment'
      && !(await this.requireIdentityLinkingAssurance(
        req,
        res,
        'API keys cannot be used to enroll passkeys.',
        'Please sign in again before enrolling a passkey.',
      ))) {
      return;
    }
    try {
      const result = await this.authAppService.createHostedPasskeyAccountAccess({
        actorUserId: req.userId,
        sessionId: req.sessionId,
        clientId: req.clientId,
        action: parseResult.data.action,
        ...(parseResult.data.nickname && { nickname: parseResult.data.nickname }),
        redirectUri: parseResult.data.redirectUri,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      this.loggerService.warn('Hosted passkey Account Access request rejected', {
        category: 'hosted_passkey_account_access_rejected',
      });
      res.status(400).json({ error: 'Unable to start hosted passkey Account Access.' });
    }
  }

  public async startHostedPasskeyAccountAccess(req: Request, res: Response) {
    const parseResult = StartHostedPasskeyAccountAccessRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }
    try {
      const browserAccess = req.cookies && this.browserSessionCookies.access(req);
      const result = await this.authAppService.startHostedPasskeyAccountAccess({
        ...parseResult.data,
        ...(browserAccess && { browserAccess }),
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      res.status(400).json({ error: 'Unable to start passkey Account Access.' });
    }
  }

  public async completeHostedPasskeyAccountAccess(req: Request, res: Response) {
    const parseResult = CompleteHostedPasskeyAccountAccessRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }
    try {
      const browserAccess = req.cookies && this.browserSessionCookies.access(req);
      const result = await this.authAppService.completeHostedPasskeyAccountAccess({
        ...parseResult.data,
        ...(browserAccess && { browserAccess }),
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      this.loggerService.warn('Hosted passkey Account Access completion rejected', {
        category: 'hosted_passkey_account_access_completion_rejected',
      });
      res.status(400).json({ error: 'Unable to complete passkey Account Access.' });
    }
  }

  public async completePasskeyStepUp(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompletePasskeyStepUpRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.completePasskeyStepUp({
        actorUserId: req.userId,
        action: parseResult.data.action,
        challengeToken: parseResult.data.challengeToken,
        response: parseResult.data.response,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async startTotpStepUp(req: AuthenticatedRequest, res: Response) {
    const parseResult = StartTotpStepUpRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.startTotpStepUp({
        actorUserId: req.userId,
        action: parseResult.data.action,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeTotpStepUp(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteTotpStepUpRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.completeTotpStepUp({
        actorUserId: req.userId,
        action: parseResult.data.action,
        challengeToken: parseResult.data.challengeToken,
        code: parseResult.data.code,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }

      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async createIdentityLinkToken(req: AuthenticatedRequest, res: Response) {
    const parseResult = CreateIdentityLinkTokenRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId || !req.user || !req.sessionId || !req.clientId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!(await this.requireIdentityLinkingAssurance(
      req,
      res,
      'API keys cannot be used to link additional sign-in methods.',
      'Please sign in again before linking another sign-in method.',
      parseResult.data.passkeyVerificationToken,
    ))) {
      return;
    }

    try {
      const result = await this.authAppService.createIdentityLinkToken({
        actorUserId: req.userId,
        actorRole: req.user.role,
        actorType: req.user.type,
        targetUserId: parseResult.data.targetUserId,
        provider: parseResult.data.provider,
        clientId: req.clientId,
        sessionId: req.sessionId,
        redirectUri: parseResult.data.redirectUri,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch {
      this.loggerService.warn('Identity link request rejected', { category: 'identity_link_rejected' });
      res.status(400).json({ error: 'Unable to start identity linking.' });
    }
  }

  public async authenticateMsEntraLink(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteMsEntraLinkRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const principal = req.microsoftPrincipal;
    if (!principal) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const allowed = await isAllowedUser(this.allowedUserAppService, principal.email, this.configService);
    if (!allowed) {
      res.status(403).json({
        error: 'This Microsoft account is not permitted by this GAIA deployment. Ask an administrator to add it to the allowed-user list.',
        code: 'identity_link_email_not_allowed',
      });
      return;
    }

    try {
      const returnUri = await this.authAppService.getIdentityLinkReturnTarget(
        parseResult.data.linkToken,
        'msentra',
      );
      const browserAccess = req.cookies && this.browserSessionCookies.access(req);
      const outcome = await this.authAppService.linkMsEntraIdentity(
        parseResult.data.linkToken,
        principal,
        ...(browserAccess ? [browserAccess] : []),
      );

      res.status(200).json({ linked: true, provider: 'msentra', returnUri, outcome });
    } catch (error) {
      this.loggerService.warn('[IdentityLink] Microsoft identity callback rejected', {
        provider: 'msentra',
        outcome: 'rejected',
      });
      if (error instanceof AppError && error.code === 'account_access_session_mismatch') {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      if (error instanceof AppError && error.code === 'identity_link_conflict') {
        res.status(409).json({
          error: 'This Microsoft account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.',
          code: 'identity_link_conflict',
        });
        return;
      }
      res.status(400).json({ error: 'Unable to link Microsoft identity.' });
    }
  }

  public async createExternalIdentityClaimToken(req: AuthenticatedRequest, res: Response) {
    const parseResult = CreateExternalIdentityClaimTokenRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId || !req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.createExternalIdentityClaimToken({
        actorUserId: req.userId,
        actorRole: req.user.role,
        actorType: req.user.type,
        provider: parseResult.data.provider,
        providerUserId: parseResult.data.providerUserId,
        providerUsername: parseResult.data.providerUsername,
        redirectUri: parseResult.data.redirectUri,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeExternalIdentityClaim(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteExternalIdentityClaimRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      await this.authAppService.completeExternalIdentityClaim(parseResult.data.claimToken, req.userId);
      res.status(200).json({ message: 'External identity linked successfully' });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async createExternalIdentityUnlinkToken(req: AuthenticatedRequest, res: Response) {
    const parseResult = CreateExternalIdentityUnlinkTokenRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId || !req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await this.authAppService.createExternalIdentityUnlinkToken({
        actorUserId: req.userId,
        actorRole: req.user.role,
        actorType: req.user.type,
        provider: parseResult.data.provider,
        providerUserId: parseResult.data.providerUserId,
        providerUsername: parseResult.data.providerUsername,
        redirectUri: parseResult.data.redirectUri,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });

      res.status(200).json(result);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async completeExternalIdentityUnlink(req: AuthenticatedRequest, res: Response) {
    const parseResult = CompleteExternalIdentityUnlinkRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (!(await this.requireIdentityLinkingAssurance(
      req,
      res,
      'API keys cannot be used to unlink external accounts.',
      'Please sign in again before unlinking external accounts.',
      parseResult.data.passkeyVerificationToken,
    ))) {
      return;
    }

    try {
      await this.authAppService.completeExternalIdentityUnlink(parseResult.data.unlinkToken, req.userId);
      res.status(200).json({ message: 'External identity unlinked successfully' });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  public async discordLinkCallback(req: Request, res: Response) {
    await this.handleExternalIdentityLinkCallback(req, res, 'discord');
  }

  public async slackLinkCallback(req: Request, res: Response) {
    await this.handleExternalIdentityLinkCallback(req, res, 'slack');
  }

  public async telegramLinkCallback(req: Request, res: Response) {
    await this.handleExternalIdentityLinkCallback(req, res, 'telegram');
  }

  private async handleExternalIdentityLinkCallback(
    req: Request,
    res: Response,
    provider: ExternalIdentityLinkCallbackProvider,
  ): Promise<void> {
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const providerError = typeof req.query.error === 'string' ? req.query.error : undefined;
    const providerLabel = EXTERNAL_IDENTITY_LINK_PROVIDER_LABELS[provider];

    if (!state) {
      res.status(400).send(`Missing ${providerLabel} authorization state.`);
      return;
    }

    let callbackState: z.infer<typeof ExternalIdentityLinkCallbackStateSchema>;
    try {
      callbackState = ExternalIdentityLinkCallbackStateSchema.parse(
        JSON.parse(Buffer.from(state, 'base64url').toString('utf8')),
      );
    } catch {
      res.status(400).send(`Invalid ${providerLabel} authorization state.`);
      return;
    }

    let trustedRedirect: URL;
    try {
      const returnTarget = await this.authAppService.getIdentityLinkReturnTarget(
        callbackState.linkToken,
        provider,
        ...(req.cookies ? [this.browserSessionCookies.access(req)] : []),
      );
      if (!returnTarget) throw new Error('Missing Account Access return target');
      trustedRedirect = new URL(returnTarget);
    } catch {
      this.loggerService.warn('[IdentityLink] External provider callback rejected', {
        provider,
        outcome: 'invalid_transaction',
      });
      res.status(400).send(`Invalid or expired ${providerLabel} Account Access request.`);
      return;
    }

    if (!code || providerError) {
      this.redirectExternalProviderError(res, trustedRedirect, provider, providerError);
      return;
    }

    try {
      await this.completeExternalIdentityLink(provider, callbackState, code);
      const redirectUrl = new URL(trustedRedirect);
      redirectUrl.searchParams.set('linkProvider', provider);
      redirectUrl.searchParams.set('linkStatus', 'success');
      res.redirect(redirectUrl.toString());
    } catch (error) {
      const failure = error instanceof AppError && error.code === 'identity_link_conflict'
        ? {
          code: 'identity_link_conflict',
          message: `This ${providerLabel} account is linked to another GAIA account. Sign in with that account or unlink it there before linking it here.`,
        }
        : {
          code: 'identity_link_failed',
          message: `${providerLabel} could not be linked.`,
        };
      this.redirectExternalIdentityLinkFailure(
        res,
        trustedRedirect,
        provider,
        failure.code,
        failure.message,
      );
    }
  }

  private redirectExternalProviderError(
    res: Response,
    trustedRedirect: URL,
    provider: ExternalIdentityLinkCallbackProvider,
    providerError?: string,
  ): void {
    const cancelled = Boolean(providerError && EXTERNAL_IDENTITY_LINK_CANCELLATION_ERRORS.has(providerError));
    const label = EXTERNAL_IDENTITY_LINK_PROVIDER_LABELS[provider];

    this.redirectExternalIdentityLinkFailure(
      res,
      trustedRedirect,
      provider,
      cancelled ? 'identity_link_cancelled' : 'identity_link_failed',
      cancelled ? `${label} linking was cancelled.` : `${label} could not be linked.`,
    );
  }

  private async completeExternalIdentityLink(
    provider: ExternalIdentityLinkCallbackProvider,
    state: z.infer<typeof ExternalIdentityLinkCallbackStateSchema>,
    code: string,
  ): Promise<void> {
    switch (provider) {
      case 'discord':
        await this.authAppService.completeDiscordLink(state.linkToken, code);
        return;
      case 'slack':
        await this.authAppService.completeSlackLink(state.linkToken, code, state.nonce);
        return;
      case 'telegram':
        await this.authAppService.completeTelegramLink(state.linkToken, code, state.nonce);
    }
  }

  private redirectExternalIdentityLinkFailure(
    res: Response,
    trustedRedirect: URL,
    provider: ExternalIdentityLinkCallbackProvider,
    code: string,
    message: string,
  ): void {
    const redirectUrl = new URL(trustedRedirect);
    redirectUrl.searchParams.set('linkProvider', provider);
    redirectUrl.searchParams.set('linkStatus', 'error');
    redirectUrl.searchParams.set('error', message);
    redirectUrl.searchParams.set('errorCode', code);
    res.redirect(redirectUrl.toString());
  }
}
