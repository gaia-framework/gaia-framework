import { apiPathPrefix, withoutTrailingSlashes } from '../../../../../../config/apiPathPrefix.js';
import { inject, injectable } from "inversify";
import { NextFunction, Request, Response } from "express";
import type { z } from "zod";
import AuthTypes from "../../../di/types.js";
import { CliOAuthService } from "../../../../application/services/oauth/CliOAuthService.js";
import { OAuthExchangeError } from "../../../../application/services/oauth/CliOAuthServiceImpl.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { TokenService } from "../../../../../../shared/interfaces/TokenService.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import type { AssuranceLevel, AssuranceMethod } from '../../../../../../core/domain/models/Assurance.js';
import type { UserService } from '../../../../../user/domain/services/UserService.js';
import UserTypes from '../../../../../user/infrastructure/di/types.js';
import { hasCurrentAuthSessionVersion } from '../../../../domain/services/AuthSessionVersion.js';
import type { AuthorizationSessionService } from '../../../../application/services/sessions/AuthorizationSessionService.js';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';

import {
  AuthorizeRequestSchema,
  TokenRequestSchema,
  AuthorizationCodeTokenRequestSchema,
  RevokeRequestSchema,
  OperationAuthorizationRequestSchema,
  CompleteOperationAuthorizationSchema,
} from '../requests/OAuthRequestSchemas.js';

@injectable()
export class OAuthController {
  constructor(
    @inject(AuthTypes.CliOAuthService) private readonly cliOAuthService: CliOAuthService,
    @inject(SharedTypes.TokenService) private readonly tokenService: TokenService,
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly authorizationSessionService: AuthorizationSessionService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  async authorize(req: Request, res: Response, next?: NextFunction) {
    const parseResult = AuthorizeRequestSchema.safeParse(req.query);
    if (!parseResult.success) {
      this.handleError(this.buildAuthorizeRequestError(parseResult.error), res, next);
      return;
    }

    const result = await this.cliOAuthService.authorize({
      clientId: parseResult.data.client_id,
      responseType: parseResult.data.response_type,
      nativeMode: parseResult.data.native_mode,
      redirectUri: parseResult.data.redirect_uri,
      codeChallenge: parseResult.data.code_challenge,
      codeChallengeMethod: parseResult.data.code_challenge_method,
      scope: parseResult.data.scope,
      state: parseResult.data.state,
      loginMethod: parseResult.data.login_method,
      prompt: parseResult.data.prompt,
      ...await this.getCookieSession(req),
      ip: req.ip || "unknown",
      userAgent: req.headers["user-agent"] || "unknown",
    });

    if (result.error) {
      this.handleError(new AppError(
        result.status ?? 400,
        "Invalid CLI OAuth authorization request.",
        { code: result.error },
      ), res, next);
      return;
    }

    if (result.loginRedirect) {
      res.redirect(result.loginRedirect);
      return;
    }

    res.redirect(result.redirectTo!);
  }

  async completeAuthorization(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
    if (req.authType !== "bearer" || !req.userId) {
      this.handleError(new AppError(
        403,
        "Interactive CLI OAuth authorization requires a signed-in user session.",
        { code: "interactive_session_required" },
      ), res, next);
      return;
    }

    const parseResult = AuthorizeRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      this.handleError(this.buildAuthorizeRequestError(parseResult.error), res, next);
      return;
    }

    const result = await this.cliOAuthService.authorize({
      clientId: parseResult.data.client_id,
      responseType: parseResult.data.response_type,
      nativeMode: parseResult.data.native_mode,
      redirectUri: parseResult.data.redirect_uri,
      codeChallenge: parseResult.data.code_challenge,
      codeChallengeMethod: parseResult.data.code_challenge_method,
      scope: parseResult.data.scope,
      state: parseResult.data.state,
      userId: req.userId,
      assuranceLevel: req.sessionLevel,
      authMethods: req.satisfiedMethods,
      authenticatedAt: req.authenticatedAt ?? req.authIssuedAt,
      sourceSessionId: req.sessionId,
      ip: req.ip || "unknown",
      userAgent: req.headers["user-agent"] || "unknown",
    });

    if (result.error || result.loginRedirect || !result.redirectTo) {
      this.handleError(new AppError(
        result.status ?? 400,
        "Invalid CLI OAuth authorization request.",
        { code: result.error ?? "invalid_request" },
      ), res, next);
      return;
    }

    res.status(200).json({ redirectTo: result.redirectTo });
  }

  async token(req: Request, res: Response, next?: NextFunction) {
    this.setNoStore(res);
    if (!req.is('application/x-www-form-urlencoded')) {
      this.handleError(new AppError(415, 'OAuth token requests must be form encoded.', { code: 'invalid_request' }), res, next);
      return;
    }
    const parseResult = TokenRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      this.handleError(new AppError(400, "Invalid CLI OAuth token request.", {
        code: "invalid_request",
        details: {
          fields: parseResult.error.issues.map(issue => issue.path.join(".")).filter(Boolean),
        },
      }), res, next);
      return;
    }

    try {
      const tokenResponse = parseResult.data.grant_type === 'refresh_token'
        ? await this.authorizationSessionService.rotate(parseResult.data.refresh_token, parseResult.data.client_id, {
          ip: req.ip || 'unknown', userAgent: req.headers['user-agent'] || 'unknown',
        })
        : await this.cliOAuthService.exchangeCode({
          grantType: parseResult.data.grant_type, clientId: parseResult.data.client_id,
          redirectUri: parseResult.data.redirect_uri, code: parseResult.data.code, codeVerifier: parseResult.data.code_verifier,
          ip: req.ip || "unknown", userAgent: req.headers["user-agent"] || "unknown",
        });
      res.status(200).json(tokenResponse);
    } catch (error) {
      if (error instanceof OAuthExchangeError) {
        res.status(error.statusCode).json({
          error: error.code,
          code: error.code,
          status: error.statusCode,
          message: "CLI OAuth token exchange failed.",
        });
        return;
      }

      this.handleError(error, res, next);
    }
  }

  async revoke(req: Request, res: Response, next?: NextFunction) {
    this.setNoStore(res);
    if (!req.is('application/x-www-form-urlencoded')) {
      this.handleError(new AppError(415, 'OAuth revocation requests must be form encoded.', { code: 'invalid_request' }), res, next);
      return;
    }
    const parsed = RevokeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      this.handleError(new AppError(400, 'Invalid OAuth revocation request.', { code: 'invalid_request' }), res, next);
      return;
    }
    await this.authorizationSessionService.revokeByRefreshToken(parsed.data.token, 'oauth_revocation', {
      ip: req.ip || 'unknown', userAgent: req.headers['user-agent'] || 'unknown',
    }).catch(() => undefined);
    res.status(200).end();
  }

  authorizationServerMetadata(_req: Request, res: Response) {
    const origin = withoutTrailingSlashes(this.configService.getString('apiBaseUrl'));
    const apiBasePath = apiPathPrefix(this.configService.getString('apiBasePath'));
    const apiBase = origin + apiBasePath;
    const apps = this.configService.getOptionalStringArray('auth.clients.enabledNativeApps') ?? [];
    const apple = apps.includes('ios');
    const appleReturns = this.configService.getOptionalStringArray('auth.clients.mobile.ios.redirectUris') ?? [];
    const winui = apps.includes('windows');
    const androidReturns = this.configService.getOptionalStringArray('auth.clients.mobile.android.redirectUris') ?? [];
    const android = apps.includes('android') && androidReturns.length > 0;
    res.status(200).json({
      issuer: origin,
      ...((apple || winui || android) && {
        gaia_mobile: {
          version: 1,
          ...(apple && { apple_login: 'app_scheme_v1', apple_https_redirect_uris: appleReturns }),
          ...(winui && { winui_login: 'loopback_v1' }),
          ...(android && { android_login: 'verified_app_link_v1', android_redirect_uris: androidReturns }),
          frontend_url: withoutTrailingSlashes(this.configService.getString('frontendBaseUrl')),
          api_base_url: apiBase,
        },
      }),
      authorization_endpoint: `${apiBase}/oauth/authorize`,
      token_endpoint: `${apiBase}/oauth/token`,
      revocation_endpoint: `${apiBase}/oauth/revoke`,
      jwks_uri: `${origin}/.well-known/jwks.json`,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
    });
  }

  jwks(_req: Request, res: Response) {
    res.status(200).json(this.tokenService.getJwks());
  }

  async startOperationAuthorization(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
    if (req.authType !== 'bearer' || req.clientId !== 'gaia-admin-cli' || !req.userId) {
      this.handleError(new AppError(403, 'Administrator CLI authorization requires a gaia-admin session.', {
        code: 'admin_cli_session_required',
      }), res, next);
      return;
    }
    const parsed = OperationAuthorizationRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      this.handleError(new AppError(400, 'Invalid operation authorization request.', { code: 'invalid_request' }), res, next);
      return;
    }
    try {
      const result = await this.cliOAuthService.startOperationAuthorization({
        userId: req.userId,
        clientId: req.clientId,
        action: parsed.data.action,
        redirectUri: parsed.data.redirect_uri,
        codeChallenge: parsed.data.code_challenge,
        codeChallengeMethod: parsed.data.code_challenge_method,
        state: parsed.data.state,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(201).json(result);
    } catch (error) {
      this.handleOAuthError(error, res, next);
    }
  }

  async getOperationAuthorization(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
    if (req.authType !== 'bearer' || !req.userId) {
      this.handleError(new AppError(403, 'Interactive browser authentication is required.', { code: 'interactive_session_required' }), res, next);
      return;
    }
    try {
      res.status(200).json(await this.cliOAuthService.getOperationAuthorization(this.getRouteParam(req.params.id), req.userId));
    } catch (error) {
      this.handleOAuthError(error, res, next);
    }
  }

  async completeOperationAuthorization(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
    if (req.authType !== 'bearer' || !req.userId) {
      this.handleError(new AppError(403, 'Interactive browser authentication is required.', { code: 'interactive_session_required' }), res, next);
      return;
    }
    const parsed = CompleteOperationAuthorizationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      this.handleError(new AppError(400, 'Invalid operation authorization completion.', { code: 'invalid_request' }), res, next);
      return;
    }
    try {
      const result = await this.cliOAuthService.completeOperationAuthorization({
        requestId: this.getRouteParam(req.params.id),
        userId: req.userId,
        role: req.user?.role,
        userType: req.user?.type,
        authType: req.authType,
        authIssuedAt: req.authIssuedAt,
        assuranceLevel: req.sessionLevel,
        authMethods: req.satisfiedMethods,
        authenticatedAt: req.authenticatedAt,
        passkeyVerificationToken: parsed.data.passkeyVerificationToken,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      });
      res.status(200).json(result);
    } catch (error) {
      this.handleOAuthError(error, res, next);
    }
  }

  async exchangeOperationAuthorization(req: Request, res: Response, next?: NextFunction) {
    const parsed = AuthorizationCodeTokenRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      this.handleError(new AppError(400, 'Invalid operation authorization exchange.', { code: 'invalid_request' }), res, next);
      return;
    }
    try {
      res.status(200).json(await this.cliOAuthService.exchangeOperationAuthorization({
        grantType: parsed.data.grant_type,
        clientId: parsed.data.client_id,
        redirectUri: parsed.data.redirect_uri,
        code: parsed.data.code,
        codeVerifier: parsed.data.code_verifier,
        ip: req.ip || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
      }));
    } catch (error) {
      this.handleOAuthError(error, res, next);
    }
  }

  private getRouteParam(value: string | string[]): string {
    return Array.isArray(value) ? value[0] ?? '' : value;
  }

  private async getCookieSession(req: Request): Promise<{
    userId?: string;
    assuranceLevel?: AssuranceLevel;
    authMethods?: AssuranceMethod[];
    authenticatedAt?: Date;
    sourceSessionId?: string;
  }> {
    const cookieToken = req.cookies?.['__Host-gaia_access'] ?? req.cookies?.gaia_access;
    if (!cookieToken) {
      return {};
    }

    const validation = this.tokenService.validateBearerToken(cookieToken);
    if (!validation.isValid || !validation.decoded || validation.decoded.token_use !== "access") {
      return {};
    }

    const decoded = validation.decoded;
    const userId = typeof decoded.sub === 'string' ? decoded.sub : undefined;
    const user = userId ? await this.userService.findByUserId(userId) : null;
    const sessionId = typeof decoded.sid === 'string' ? decoded.sid : undefined;
    if (user?.status !== 'active'
      || !sessionId
      || !hasCurrentAuthSessionVersion(decoded.gaiaSessionVersion, user.authSessionVersion)
      || !await this.authorizationSessionService.validateActive(sessionId, user.id, user.authSessionVersion ?? 0)) {
      return {};
    }
    const authenticatedAt = this.resolveAuthenticatedAt(decoded);
    return {
      userId,
      assuranceLevel: decoded.gaiaAssuranceLevel === 'baseline'
        || decoded.gaiaAssuranceLevel === 'elevated'
        || decoded.gaiaAssuranceLevel === 'phishing_resistant'
        ? decoded.gaiaAssuranceLevel
        : undefined,
      authMethods: Array.isArray(decoded.amr)
        ? decoded.amr.filter((method: unknown): method is string => typeof method === 'string')
        : undefined,
      authenticatedAt,
      sourceSessionId: sessionId,
    };
  }

  private resolveAuthenticatedAt(decoded: Record<string, unknown>): Date | undefined {
    if (typeof decoded.auth_time === 'number') return new Date(decoded.auth_time * 1000);
    if (typeof decoded.iat === 'number') return new Date(decoded.iat * 1000);
    return undefined;
  }

  private handleOAuthError(error: unknown, res: Response, next?: NextFunction): void {
    if (error instanceof OAuthExchangeError) {
      res.status(error.statusCode).json({
        error: error.code,
        code: error.code,
        status: error.statusCode,
        message: error.code === 'assurance_required'
          ? 'Additional verification is required.'
          : 'CLI authorization failed.',
        ...(error.details ? { details: error.details } : {}),
      });
      return;
    }
    this.handleError(error, res, next);
  }

  private buildAuthorizeRequestError(error: z.ZodError): AppError {
    const fields = error.issues.map(issue => issue.path.join(".")).filter(Boolean);
    return new AppError(
      400,
      "Invalid CLI OAuth authorization request. Run `gaia login`; this endpoint requires a full PKCE request generated by the CLI.",
      {
        code: "invalid_request",
        details: {
          fields,
          required: ["client_id", "response_type", "redirect_uri", "code_challenge", "code_challenge_method", "state"],
        },
      },
    );
  }

  private handleError(error: unknown, res: Response, next?: NextFunction): void {
    if (next) {
      next(error);
      return;
    }

    if (error instanceof AppError) {
      res.status(error.statusCode).json(error.toJSON());
      return;
    }

    res.status(500).json({ error: "server_error", code: "server_error", status: 500 });
  }

  private setNoStore(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  }
}
