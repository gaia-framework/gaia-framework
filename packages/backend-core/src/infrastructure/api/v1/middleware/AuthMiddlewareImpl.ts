import { inject, injectable } from 'inversify';
import { SharedTypes } from '../../../../shared/di/types.js';
import { hasCompleteHumanAccessClaims, TokenService } from '../../../../shared/interfaces/TokenService.js';
import type { AuthMiddleware } from '../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import AuthTypes from '../../../../modules/auth/infrastructure/di/types.js';
import { ApiKeyAppService } from '../../../../modules/auth/application/services/api-keys/ApiKeyAppService.js';
import { UserService } from '../../../../modules/user/domain/services/UserService.js';
import UserTypes from '../../../../modules/user/infrastructure/di/types.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import { NextFunction, Response } from "express";
import { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { ConfigService } from '@gaia-framework/config';
import { ASSURANCE_LEVELS, AssuranceLevel, deriveAssurancePrincipalClass } from '../../../../core/domain/models/Assurance.js';

import type { MicrosoftIdentityGateway } from '../../../../modules/auth/application/ports/MicrosoftIdentityGateway.js';
import type { BotApiKeyCapability } from '../../../../modules/auth/domain/models/ApiKey.js';
import type { ExternalSessionExchangeService } from '../../../../modules/auth/application/services/external-sessions/ExternalSessionExchangeService.js';
import type { User } from '../../../../modules/user/domain/models/User.js';
import { hasCurrentAuthSessionVersion } from '../../../../modules/auth/domain/services/AuthSessionVersion.js';
import {
  BOT_EXTERNAL_IDENTITY_PROVIDERS,
  type BotExternalIdentityProvider,
} from '../../../../shared/types/BotServiceAuthority.js';
import type { AuthorizationSessionService } from '../../../../modules/auth/application/services/sessions/AuthorizationSessionService.js';
import { BrowserSessionCookieService } from '../../../../modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';

@injectable()
export class AuthMiddlewareImpl implements AuthMiddleware {
  constructor(
    @inject(SharedTypes.TokenService) private readonly tokenService: TokenService,
    @inject(AuthTypes.ApiKeyAppService) private readonly apiKeyAppService: ApiKeyAppService,
    @inject(UserTypes.UserService) private readonly userAppService: UserService,
    @inject(AuthTypes.ExternalSessionExchangeService)
    private readonly externalSessionExchangeService: ExternalSessionExchangeService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly authorizationSessionService: AuthorizationSessionService,
    @inject(AuthTypes.BrowserSessionCookieService) private readonly browserSessionCookies: BrowserSessionCookieService,
    @inject(AuthTypes.MicrosoftIdentityGateway) private readonly microsoftIdentityGateway: MicrosoftIdentityGateway,
  ) {}

  public authenticate = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    return this.authenticateInternal(req, res, next, false);
  };

  public authenticateHumanSession = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    return this.authenticateInternal(req, res, () => {
      if (req.authType !== 'bearer' || req.userType === 'service' || req.actorServiceUserId || !req.sessionId) {
        return res.status(403).json({ error: 'A human authorization session is required.' });
      }
      return next();
    }, false);
  };

  public authenticateAllowUnavailable = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    return this.authenticateInternal(req, res, next, true);
  };

  public authenticateScopedApiKey = (requiredCapabilities: readonly BotApiKeyCapability[]) =>
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const authToken = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice('Bearer '.length).trim()
        : undefined;
      const hasBrowserSession = Boolean(this.browserSessionCookies.access(req) || (authToken && !authToken.startsWith('sk-gaia')));
      if (hasBrowserSession) {
        return this.authenticateInternal(req, res, () =>
          res.status(403).json({ error: 'A scoped bot service key is required.' }), false);
      }
      return this.apiKeyAuthentication(req, res, next, {
        allowScoped: true,
        requireScoped: true,
        requiredCapabilities,
      });
    };

  public authenticateSessionOrScopedApiKey = (requiredCapabilities: readonly BotApiKeyCapability[]) =>
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const authToken = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice('Bearer '.length).trim()
        : undefined;
      const apiKeyHeader = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : undefined;
      if (authToken?.startsWith('sk-gaia') || apiKeyHeader?.startsWith('sk-gaia')) {
        return this.apiKeyAuthentication(req, res, next, { allowScoped: true, requireScoped: true, requiredCapabilities });
      }
      return this.authenticateInternal(req, res, () => {
        if (req.authType === 'apiKey' || req.userType === 'service' || req.actorServiceUserId) {
          return res.status(403).json({ error: 'A scoped bot service key is required for this operation.' });
        }
        return next();
      }, false);
    };

  private readonly authenticateInternal = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
    allowUnavailableUser: boolean,
  ) => {
    const apiKeyHeader = req.headers["x-api-key"] as string | undefined;
    const authToken = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice("Bearer ".length).trim()
      : undefined;
    const cookieToken = this.browserSessionCookies.access(req);

    // API key (either Authorization bearer sk-gaia... or x-api-key)
    const rawApiKey =
      authToken?.startsWith("sk-gaia") ? authToken :
        apiKeyHeader?.startsWith("sk-gaia") ? apiKeyHeader :
          undefined;

    // Cookie or bearer JWT (GAIA-issued only)
    const hasUserToken = Boolean(cookieToken || (authToken && !authToken.startsWith("sk-gaia")));

    if (hasUserToken) {
      return this.bearerAuthentication(req, res, next, allowUnavailableUser);
    }

    if (rawApiKey) {
      return this.apiKeyAuthentication(req, res, next);
    }

    return this.rejectBearer(res, "Unauthorized: Missing authentication", 'invalid_request');
  };

  public authenticateMsEntra = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    return this.entraBearerAuthentication(req, res, next);
  }

  private readonly apiKeyAuthentication = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
    policy: {
      allowScoped?: boolean;
      requireScoped?: boolean;
      requiredCapabilities?: readonly BotApiKeyCapability[];
    } = {},
  ) => {
    const apiKeyHeaderRaw = req.headers["x-api-key"];
    const apiKeyHeader =
      typeof apiKeyHeaderRaw === "string" ? apiKeyHeaderRaw.trim() : undefined;

    const authToken = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice("Bearer ".length).trim()
      : undefined;

    // Prefer an API key from Authorization if it's an API key; otherwise fall back to x-api-key
    const rawApiKey =
      authToken?.startsWith("sk-gaia") ? authToken
        : apiKeyHeader?.startsWith("sk-gaia") ? apiKeyHeader
          : undefined;

    if (!rawApiKey) {
      return res.status(401).json({ error: "Unauthorized: Missing API Key" });
    }

    const storedApiKey = await this.apiKeyAppService.findByRawSecret(rawApiKey);
    if (!storedApiKey) {
      return res.status(401).json({ error: "Unauthorized: Invalid API Key" });
    }

    if (storedApiKey.authorizationMode === 'scoped' && !policy.allowScoped) {
      return res.status(403).json({ error: 'This scoped API key is not authorized for this route.' });
    }
    if (policy.requireScoped && storedApiKey.authorizationMode !== 'scoped') {
      return res.status(403).json({ error: 'A scoped bot service key is required.' });
    }
    const missingCapability = policy.requiredCapabilities?.find(
      capability => !(storedApiKey.capabilities ?? []).includes(capability),
    );
    if (missingCapability) {
      return res.status(403).json({ error: 'The API key does not have the required capability.' });
    }

    req.userId = storedApiKey.userId;

    const user = await this.userAppService.findByUserId(req.userId);
    if (user?.status !== 'active') {
      return res.status(401).json({ error: "Unauthorized: User not found" });
    }
    if (policy.requireScoped && (user.type !== 'service' || user.servicePurpose !== 'bot')) {
      return res.status(403).json({ error: 'The API key owner is not an active bot service.' });
    }

    req.user = user;
    req.role = user.role;
    req.userType = user.type;
    req.principalClass = deriveAssurancePrincipalClass(user);
    req.authType = 'apiKey';
    req.apiKeyId = storedApiKey.id;
    req.apiKeyAuthorizationMode = storedApiKey.authorizationMode ?? 'full';
    req.apiKeyCapabilities = storedApiKey.capabilities ?? [];

    await this.apiKeyAppService.updateLastUsedAt(storedApiKey.id);

    return next();
  };

  private readonly bearerAuthentication = async (req: any, res: Response, next: NextFunction, allowUnavailableUser = false) => {
    const token = this.resolveBearerToken(req);
    if (!token) {
      return this.rejectBearer(res, "Unauthorized: Missing bearer token", 'invalid_request');
    }

    const validationResult = this.tokenService.validateBearerToken(token);
    if (!validationResult.isValid || !validationResult.decoded) {
      return this.rejectBearer(res, "Unauthorized: Invalid token");
    }

    const claims = validationResult.decoded;
    if (claims.token_use === "local_agent") {
      return this.rejectBearer(res, "Unauthorized: Token is not valid for API access");
    }

    const user = await this.userAppService.findByUserId(claims.sub as string);

    if (!user) {
      this.loggerService.warn(`[Auth] User not found for sub: ${claims.sub} (provider: ${claims.provider ?? "n/a"})`);
      return this.rejectBearer(res, "Unauthorized: User not found");
    }
    const bearerValidationError = await this.validateBearerAuthority(claims, user);
    if (bearerValidationError) return this.rejectBearer(res, bearerValidationError);

    if (this.isUnavailableUser(user.status, allowUnavailableUser)) {
      return res.status(403).json({ error: 'Account is unavailable because deletion is pending or completed' });
    }

    const delegatedActor = await this.validateDelegatedActor(claims);
    if (this.isInvalidDelegatedSession(claims.token_use, user.status, delegatedActor)) {
      return this.rejectBearer(res, 'Unauthorized: Delegated session is no longer active');
    }

    this.applyBearerRequestContext(req, user, claims, delegatedActor || undefined);
    if (this.browserSessionCookies.access(req) && !this.validateCookieRequest(req, claims.sid as string)) {
      return res.status(403).json({ error: 'CSRF validation failed', code: 'csrf_validation_failed' });
    }
    next();
  };

  private async validateBearerAuthority(claims: any, user: User): Promise<string | undefined> {
    if (claims.token_use !== 'access' && claims.token_use !== 'external_service_session') {
      return 'Unauthorized: Token is not valid for API access';
    }
    if (claims.token_use === 'access' && !this.isValidHumanAccessToken(claims)) {
      return 'Unauthorized: Invalid session token';
    }
    if (!hasCurrentAuthSessionVersion(claims.gaiaSessionVersion, user.authSessionVersion)) {
      return 'Unauthorized: Session is no longer active';
    }
    if (claims.token_use === 'access'
      && !await this.authorizationSessionService.validateActive(claims.sid, user.id, user.authSessionVersion ?? 0)) {
      return 'Unauthorized: Session is no longer active';
    }
    return undefined;
  }

  private isValidHumanAccessToken(claims: any): boolean {
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return audience.includes(this.accessTokenAudience) && hasCompleteHumanAccessClaims(claims);
  }

  private resolveBearerToken(req: any): string | undefined {
    return req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice("Bearer ".length).trim()
      : this.browserSessionCookies.access(req);
  }

  private isUnavailableUser(status: string, allowUnavailableUser: boolean): boolean {
    return !allowUnavailableUser && (status === 'pending_deletion' || status === 'purged');
  }

  private isInvalidDelegatedSession(
    tokenUse: unknown,
    userStatus: string,
    delegatedActor: false | undefined | { serviceUserId: string; apiKeyId: string },
  ): boolean {
    return delegatedActor === false || (tokenUse === 'external_service_session' && userStatus !== 'active');
  }

  private applyBearerRequestContext(
    req: any,
    user: User,
    claims: any,
    delegatedActor: undefined | { serviceUserId: string; apiKeyId: string },
  ): void {
    req.user = user;
    req.userId = user.id;
    req.role = user.role;
    req.userType = user.type;
    req.principalClass = deriveAssurancePrincipalClass(user);
    req.authType = 'bearer';
    req.authIssuedAt = typeof claims.iat === 'number' ? new Date(claims.iat * 1000) : undefined;
    req.sessionLevel = typeof claims.gaiaAssuranceLevel === 'string'
      && ASSURANCE_LEVELS.includes(claims.gaiaAssuranceLevel as AssuranceLevel)
      ? claims.gaiaAssuranceLevel as AssuranceLevel
      : undefined;
    req.satisfiedMethods = Array.isArray(claims.amr)
      ? claims.amr.filter((entry: unknown): entry is string => typeof entry === 'string')
      : undefined;
    req.satisfiedLevels = req.sessionLevel ? [req.sessionLevel] : undefined;
    req.clientId = typeof claims.azp === 'string' ? claims.azp : undefined;
    req.sessionId = typeof claims.sid === 'string' ? claims.sid : undefined;
    req.scopes = typeof claims.scope === 'string' ? claims.scope.split(' ').filter(Boolean) : undefined;
    req.authenticatedAt = typeof claims.auth_time === 'number' ? new Date(claims.auth_time * 1000) : req.authIssuedAt;
    req.accessExpiresAt = typeof claims.exp === 'number' ? new Date(claims.exp * 1000) : undefined;
    if (delegatedActor) {
      req.actorServiceUserId = delegatedActor.serviceUserId;
      req.actorApiKeyId = delegatedActor.apiKeyId;
      req.actorExternalProvider = this.parseExternalProvider(claims.gaiaExternalProvider);
    }
  }

  private validateCookieRequest(req: AuthenticatedRequest, sessionId: string): boolean {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) return true;
    const origin = req.header('origin');
    if (!origin || !this.allowedBrowserOrigins().has(origin)) return false;
    const fetchSite = req.header('sec-fetch-site');
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site') return false;
    const csrfToken = req.header('x-gaia-csrf');
    return typeof csrfToken === 'string' && this.browserSessionCookies.validateCsrfToken(csrfToken, sessionId);
  }

  private rejectBearer(res: Response, message: string, error: 'invalid_request' | 'invalid_token' = 'invalid_token') {
    res.setHeader('WWW-Authenticate', `Bearer realm="${this.accessTokenAudience}", error="${error}"`);
    return res.status(401).json({ error: message });
  }

  private get accessTokenAudience(): string {
    return this.config.getOptionalString('auth.accessTokens.audience') ?? 'gaia-api';
  }

  private allowedBrowserOrigins(): Set<string> {
    const values = [
      this.config.getOptionalString('frontendBaseUrl'),
      this.config.getOptionalString('adminFrontendBaseUrl'),
    ].filter((value): value is string => Boolean(value));
    return new Set(values.map(value => new URL(value).origin));
  }

  private parseExternalProvider(value: unknown): BotExternalIdentityProvider | undefined {
    return typeof value === 'string'
      && BOT_EXTERNAL_IDENTITY_PROVIDERS.includes(value as BotExternalIdentityProvider)
      ? value as BotExternalIdentityProvider
      : undefined;
  }

  private async validateDelegatedActor(claims: any): Promise<false | undefined | { serviceUserId: string; apiKeyId: string }> {
    if (claims.token_use !== 'external_service_session') return undefined;
    const actor = claims.act;
    const serviceUserId = actor && typeof actor === 'object' && typeof actor.sub === 'string'
      ? actor.sub
      : undefined;
    const apiKeyId = actor && typeof actor === 'object' && typeof actor.api_key_id === 'string'
      ? actor.api_key_id
      : undefined;
    if (!serviceUserId || !apiKeyId) return false;
    return await this.externalSessionExchangeService.isDelegatedActorActive(serviceUserId, apiKeyId)
      ? { serviceUserId, apiKeyId }
      : false;
  }

  private readonly entraBearerAuthentication = async (req: any, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.split(" ")[1] : undefined;

    if (!token) {
      return res.status(401).json({ error: "Unauthorized: Missing bearer token" });
    }

    const result = await this.microsoftIdentityGateway.verifyHumanCredential(token);

    if (!result.ok) {
      this.loggerService.warn(
        'Microsoft authentication rejected',
        {
          auth: "entra-bearer",
          code: result.code,
          method: req.method,
          path: req.path,
        }
      );

      return res.status(result.status).json({ error: microsoftPublicError(result.code), code: result.code });
    }

    req.microsoftPrincipal = result.principal;
    req.user = result.principal;
    next();
  };
}

function microsoftPublicError(code: string): string {
  switch (code) {
    case 'msentra_tenant_not_allowed': return 'This Microsoft organization is not allowed to access this deployment.';
    case 'msentra_personal_accounts_disabled': return 'Personal Microsoft accounts are not enabled on this deployment.';
    case 'msentra_delegated_scope_required': return 'A delegated Microsoft user credential is required.';
    default: return 'Unauthorized';
  }
}
