import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import AuthTypes from '../../../di/types.js';
import type { GoogleAuthService } from '../../../../application/services/providers/GoogleAuthService.js';
import type { BrowserSessionCookieService } from '../services/BrowserSessionCookieService.js';
import type { TokenResponse } from '../../../../application/services/auth/AuthAppServiceImpl.js';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type { MicrosoftIdentityGateway } from '../../../../application/ports/MicrosoftIdentityGateway.js';
import type { GoogleRedirectResultCookieService } from '../services/GoogleRedirectResultCookieService.js';
import type { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';

import {
  GoogleChallengeRequestSchema,
  GoogleCompleteRequestSchema,
  GoogleNativeLinkRequestSchema,
  GoogleHostedLinkRequestSchema,
  GoogleRedirectRequestSchema,
} from '../requests/GoogleAuthRequestSchemas.js';

const REDIRECT_STATE_PART_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

@injectable()
export class GoogleAuthController {
  constructor(
    @inject(AuthTypes.GoogleAuthService) private readonly googleAuthService: GoogleAuthService,
    @inject(AuthTypes.BrowserSessionCookieService) private readonly browserSessionCookies: BrowserSessionCookieService,
    @inject(AuthTypes.MicrosoftIdentityGateway) private readonly microsoftIdentityGateway: MicrosoftIdentityGateway,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(AuthTypes.GoogleRedirectResultCookieService)
    private readonly googleRedirectResults: GoogleRedirectResultCookieService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {}

  capabilities(_req: Request, res: Response): void {
    const googleEnabled = this.configService.getBoolean('auth.providers.google.enabled');
    const emailAuthenticationEnabled = this.configService.getBoolean('gaiaAuthEmailEnabled');
    const emailDeliveryEnabled = this.configService.getBoolean('email.enabled');
    res.status(200).json({
      methods: {
        email: { enabled: emailAuthenticationEnabled },
        passkey: { enabled: this.configService.getBoolean('auth.webauthn.enabled') },
        microsoft: {
          enabled: this.microsoftIdentityGateway.policy.enabled,
          authority: this.microsoftIdentityGateway.policy.authority,
          organizationalAccounts: this.microsoftIdentityGateway.policy.enabled,
          personalAccounts: this.microsoftIdentityGateway.policy.enablePersonalAccounts,
        },
        apple: { enabled: this.configService.getBoolean('gaiaAuthAppleEnabled') },
        google: {
          enabled: googleEnabled,
          ...(googleEnabled ? {
            clientId: this.configService.getOptionalString('auth.providers.google.clientId'),
            redirectUri: this.configService.getOptionalString('auth.providers.google.redirectUri'),
            stateCookieDomain: this.configService.getOptionalString('auth.providers.google.stateCookieDomain'),
          } : {}),
        },
      },
      features: {
        accountEmailChange: { enabled: emailDeliveryEnabled },
        registrationEmailConfirmation: { enabled: emailAuthenticationEnabled && emailDeliveryEnabled },
        passwordRecovery: { enabled: emailAuthenticationEnabled && emailDeliveryEnabled },
      },
    });
  }

  async createChallenge(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = GoogleChallengeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Google challenge request.', code: 'invalid_request' });
      return;
    }
    try {
      if (parsed.data.purpose === 'login' && !this.isTrustedBrowserRequest(req)) {
        throw new AppError(403, 'Google authentication request was rejected.', { code: 'untrusted_browser_origin' });
      }
      const result = await this.googleAuthService.createChallenge({
        purpose: parsed.data.purpose,
        clientId: this.resolveClient(req),
        userId: parsed.data.purpose === 'login' ? undefined : req.userId,
        sessionId: parsed.data.purpose === 'login' ? undefined : req.sessionId,
        authorizationToken: parsed.data.authorizationToken,
      });
      res.status(201).json(result);
    } catch (error) {
      this.sendError(res, error);
    }
  }

  async complete(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = GoogleCompleteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Google completion request.', code: 'invalid_request' });
      return;
    }
    try {
      if (parsed.data.purpose === 'login' && !this.isTrustedBrowserRequest(req)) {
        throw new AppError(403, 'Google authentication request was rejected.', { code: 'untrusted_browser_origin' });
      }
      const result = await this.googleAuthService.complete({
        ...parsed.data,
        clientId: this.resolveClient(req),
        userId: parsed.data.purpose === 'login' ? undefined : req.userId,
        sessionId: parsed.data.purpose === 'login' ? undefined : req.sessionId,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      if (result.kind === 'identity_link') {
        res.status(200).json({ linked: true, provider: 'google' });
        return;
      }
      if (result.kind === 'self_service_verification') {
        res.status(200).json(result.result);
        return;
      }
      if ('requiresTotp' in result.result && result.result.requiresTotp) {
        res.status(200).json(result.result);
        return;
      }
      const tokenResult = result.result as TokenResponse;
      await this.browserSessionCookies.replace(req, res, tokenResult.access_token, tokenResult.refresh_token!);
      res.status(200).json({
        session: tokenResult.session,
        expiresIn: tokenResult.expires_in,
        csrfToken: this.browserSessionCookies.createCsrfToken(tokenResult.session.id),
      });
    } catch (error) {
      this.sendError(res, error);
    }
  }

  async completeNativeLink(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = GoogleNativeLinkRequestSchema.safeParse(req.body);
    if (!parsed.success || !req.userId || !req.sessionId || !req.clientId) {
      res.status(parsed.success ? 401 : 400).json({ error: 'Invalid Google native link request.', code: 'invalid_request' });
      return;
    }
    try {
      const result = await this.googleAuthService.completeNativeLink({
        ...parsed.data,
        userId: req.userId,
        sessionId: req.sessionId,
        clientId: req.clientId,
      });
      res.status(200).json({ linked: true, provider: result.provider });
    } catch (error) {
      this.sendError(res, error);
    }
  }

  async completeHostedLink(req: Request, res: Response): Promise<void> {
    const parsed = GoogleHostedLinkRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Google hosted link request.', code: 'invalid_request' });
      return;
    }
    if (!this.isTrustedBrowserRequest(req)) {
      res.status(403).json({ error: 'Google authentication request was rejected.', code: 'untrusted_browser_origin' });
      return;
    }
    try {
      const browserAccess = req.cookies && this.browserSessionCookies.access(req);
      const result = await this.googleAuthService.completeHostedLink({
        ...parsed.data,
        ...(browserAccess && { browserAccess }),
      });
      res.status(200).json({ linked: true, provider: result.provider, returnUri: result.returnUri });
    } catch (error) {
      this.sendError(res, error);
    }
  }

  async completeRedirect(req: Request, res: Response): Promise<void> {
    const parsed = GoogleRedirectRequestSchema.safeParse(req.body);
    const state = parsed.success ? this.parseRedirectState(parsed.data.state) : undefined;
    const csrfValid = parsed.success && this.validGoogleCsrf(req, parsed.data.g_csrf_token);
    if (!parsed.success || !state || !csrfValid) {
      this.loggerService.warn('Google redirect response rejected before credential verification', {
        category: 'google_redirect_invalid',
        payloadValid: parsed.success,
        stateValid: Boolean(state),
        csrfValid,
      });
      this.redirectWithResult(res, {
        kind: 'error',
        code: 'invalid_google_redirect',
        message: 'Google returned an invalid sign-in response. Please try again.',
      });
      return;
    }

    try {
      const result = await this.googleAuthService.complete({
        purpose: 'login',
        challengeToken: state.challengeToken,
        nonce: state.nonce,
        credential: parsed.data.credential,
        clientId: 'gaia-web',
        userId: undefined,
        sessionId: undefined,
        authorizationToken: undefined,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      if (result.kind !== 'login') {
        throw new AppError(400, 'Google returned an invalid sign-in response.', { code: 'invalid_google_redirect' });
      }
      if ('requiresTotp' in result.result && result.result.requiresTotp) {
        this.redirectWithResult(res, { kind: 'totp', challenge: result.result });
        return;
      }
      const tokenResult = result.result as TokenResponse;
      await this.browserSessionCookies.replace(req, res, tokenResult.access_token, tokenResult.refresh_token!);
      this.redirectWithResult(res, { kind: 'success' });
    } catch (error) {
      const failure = this.redirectFailure(error);
      this.redirectWithResult(res, { kind: 'error', ...failure });
    }
  }

  consumeRedirectResult(req: Request, res: Response): void {
    if (!this.isTrustedBrowserRequest(req)) {
      res.status(403).json({ error: 'Google redirect result request was rejected.', code: 'untrusted_browser_origin' });
      return;
    }
    const result = this.googleRedirectResults.consume(req, res);
    if (!result) {
      res.status(400).json({
        error: 'This Google sign-in result is missing, expired, or was already used. Please try again.',
        code: 'google_redirect_result_unavailable',
      });
      return;
    }
    res.status(200).json(result);
  }

  private resolveClient(req: Request): 'gaia-web' | 'gaia-admin-web' {
    return req.get('X-GAIA-Client') === 'gaia-admin-web' ? 'gaia-admin-web' : 'gaia-web';
  }

  private parseRedirectState(value: string): { challengeToken: string; nonce: string } | undefined {
    const separator = value.indexOf('.');
    if (separator < 0 || value.indexOf('.', separator + 1) >= 0) return undefined;
    const challengeToken = value.slice(0, separator);
    const nonce = value.slice(separator + 1);
    return REDIRECT_STATE_PART_PATTERN.test(challengeToken) && REDIRECT_STATE_PART_PATTERN.test(nonce)
      ? { challengeToken, nonce }
      : undefined;
  }

  private validGoogleCsrf(req: Request, requestToken: string): boolean {
    const cookieToken = req.cookies?.g_csrf_token;
    if (typeof cookieToken !== 'string') return false;
    const left = Buffer.from(cookieToken);
    const right = Buffer.from(requestToken);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  }

  private redirectWithResult(
    res: Response,
    result: Parameters<GoogleRedirectResultCookieService['set']>[1],
  ): void {
    this.googleRedirectResults.set(res, result);
    res.redirect(303, this.configService.getString('auth.providers.google.redirectCompletionUri'));
  }

  private redirectFailure(error: unknown): { code: string; message: string } {
    if (error instanceof AppError && error.expose) {
      return {
        code: error.code?.slice(0, 128) || 'google_authentication_failed',
        message: error.message.slice(0, 512),
      };
    }
    return {
      code: 'google_authentication_failed',
      message: 'Google authentication could not be completed. Please try again.',
    };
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
    if (!originAllowed) return false;
    if (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'same-site') return true;
    if (fetchSite !== 'cross-site') return false;

    return req.get('Sec-Fetch-Mode') === 'cors'
      && (!req.get('Sec-Fetch-Dest') || req.get('Sec-Fetch-Dest') === 'empty');
  }

  private sendError(res: Response, error: unknown): void {
    if (error instanceof AppError) {
      res.status(error.statusCode).json(error.toJSON());
      return;
    }
    res.status(500).json({ error: 'Google authentication could not be completed.', code: 'google_authentication_failed' });
  }
}
