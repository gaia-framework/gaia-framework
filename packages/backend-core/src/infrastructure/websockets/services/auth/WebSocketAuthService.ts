import type { HumanSocketAuthority } from '../../../../shared/types/WebSocketRenewal.js';
import { injectable, inject } from "inversify";
import { hasCompleteHumanAccessClaims, TokenService } from "../../../../shared/interfaces/TokenService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import { ApiKeyAppService } from "../../../../modules/auth/application/services/api-keys/ApiKeyAppService.js";
import AuthTypes from "../../../../modules/auth/infrastructure/di/types.js";
import { UserService } from "../../../../modules/user/domain/services/UserService.js";
import UserTypes from "../../../../modules/user/infrastructure/di/types.js";
import type { ExternalSessionExchangeService } from "../../../../modules/auth/application/services/external-sessions/ExternalSessionExchangeService.js";
import { hasCurrentAuthSessionVersion } from '../../../../modules/auth/domain/services/AuthSessionVersion.js';
import type { WebSocketBotPlatform } from '../../routing/WebSocketBotPlatformResolver.js';
import type { AuthorizationSessionService } from '../../../../modules/auth/application/services/sessions/AuthorizationSessionService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { ConfigService } from '@gaia-framework/config';

const ACCESS_TOKEN_COOKIE_NAMES = new Set(['__Host-gaia_access', 'gaia_access']);

export type WebSocketAuthResult =
  | {
    kind: "user";
    userId: string;
    actorServiceUserId?: string;
    actorApiKeyId?: string
  }
  | { kind: "local_agent"; userId: string; localAgentSessionId: string }
  | {
    kind: "bot_delivery";
    serviceUserId: string;
    apiKeyId: string;
    platform: WebSocketBotPlatform
  };

@injectable()
export class WebSocketAuthService {
  constructor(
    @inject(SharedTypes.TokenService) private readonly tokenService: TokenService,
    @inject(AuthTypes.ApiKeyAppService) private readonly apiKeyAppService: ApiKeyAppService,
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(AuthTypes.ExternalSessionExchangeService)
    private readonly externalSessionExchangeService: ExternalSessionExchangeService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly authorizationSessions: AuthorizationSessionService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  public async validateToken(
    authorizationHeader?: string,
    cookieHeader?: string
  ): Promise<string | undefined> {
    const result = await this.validateUserToken(authorizationHeader, cookieHeader);

    return result.kind === "user" ? result.userId : undefined;
  }

  public async assertDelegatedSessionActive(input: {
    userId: string;
    actorServiceUserId?: string;
    actorApiKeyId?: string;
  }): Promise<void> {
    if (!input.actorServiceUserId && !input.actorApiKeyId) {
      return;
    }
    if (!input.actorServiceUserId || !input.actorApiKeyId) {
      throw new Error('Delegated session authority is incomplete');
    }

    const [actorActive, user] = await Promise.all([
      this.externalSessionExchangeService.isDelegatedActorActive(
        input.actorServiceUserId,
        input.actorApiKeyId,
      ),
      this.userService.findByUserId(input.userId),
    ]);

    if (!actorActive || user?.status !== 'active' || user.type !== 'user') {
      throw new Error('Delegated session is no longer active');
    }
  }

  public async validateUserToken(
    authorizationHeader?: string,
    cookieHeader?: string
  ): Promise<WebSocketAuthResult> {
    const token = this.extractToken(authorizationHeader, undefined, cookieHeader);

    if (!token) {
      throw new Error('No token provided');
    }

    if (this.isApiKey(token)) {
      return { kind: "user", userId: await this.validateApiKey(token) };
    }

    const claims = this.validateBearerTokenClaims(token);

    if (claims.token_use === "local_agent") {
      throw new Error("Local agent token is not valid for this WebSocket route");
    }

    const userId = this.extractSubject(claims);
    const user = await this.requireCurrentUserSession(userId, claims.gaiaSessionVersion);

    if (claims.token_use === 'access') {
      const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];

      if (!audience.includes(this.config.getOptionalString('auth.accessTokens.audience') ?? 'gaia-api')
        || !hasCompleteHumanAccessClaims(claims)
        || !await this.authorizationSessions.validateActive(claims.sid!, userId, user.authSessionVersion ?? 0)) {
        throw new Error('Session is no longer active');
      }

      return { kind: "user", userId };
    }

    if (claims.token_use !== 'external_service_session')
      throw new Error('Invalid WebSocket token use');

    const actor = await this.validateDelegatedActor(claims);

    if (!actor || user?.status !== 'active' || user.type !== 'user') {
      throw new Error('Delegated session is no longer active');
    }

    return {
      kind: 'user',
      userId,
      actorServiceUserId: actor.serviceUserId,
      actorApiKeyId: actor.apiKeyId,
    };
  }

  /** Called only after the upgrade has passed validateUserToken. */
  public humanAuthority(authorizationHeader?: string, cookieHeader?: string): HumanSocketAuthority | undefined {
    const token = this.extractToken(authorizationHeader, undefined, cookieHeader);

    if (!token || this.isApiKey(token))
      return undefined;

    const claims = this.validateBearerTokenClaims(token);

    if (claims.token_use !== 'access' || !hasCompleteHumanAccessClaims(claims) || typeof claims.exp !== 'number')
      return undefined;

    return {
      userId: claims.sub!,
      sessionId: claims.sid!,
      clientId: claims.azp!,
      sessionVersion: claims.gaiaSessionVersion!,
      expiresAt: claims.exp * 1000
    };
  }

  public async assertHumanSessionActive(authority: HumanSocketAuthority): Promise<void> {
    await this.requireCurrentUserSession(authority.userId, authority.sessionVersion);

    if (!await this.authorizationSessions.validateActive(authority.sessionId, authority.userId, authority.sessionVersion)) {
      throw new Error('Session is no longer active');
    }
  }

  public async validateLocalAgentToken(
    authorizationHeader?: string,
    accessToken?: string,
    cookieHeader?: string
  ): Promise<WebSocketAuthResult> {
    const token = this.extractToken(authorizationHeader, accessToken, cookieHeader);

    if (!token) {
      throw new Error('No token provided');
    }

    if (this.isApiKey(token)) {
      throw new Error("API keys are not valid for local agent WebSocket connections");
    }

    const claims = this.validateBearerTokenClaims(token);

    if (
      claims.token_use !== "local_agent"
      || claims.aud !== "gaia.local_agent"
      || claims.scope !== "local_agent.connect"
      || typeof claims.local_agent_session_id !== "string"
    ) {
      throw new Error("Invalid local agent token claims");
    }

    const userId = this.extractSubject(claims);

    await this.requireCurrentUserSession(userId, claims.gaiaSessionVersion);

    return {
      kind: "local_agent",
      userId,
      localAgentSessionId: claims.local_agent_session_id,
    };
  }

  public async validateBotDeliveryKey(
    authorizationHeader: string | undefined,
    platform: WebSocketBotPlatform,
  ): Promise<Extract<WebSocketAuthResult, { kind: 'bot_delivery' }>> {
    const token = this.extractAuthorizationToken(authorizationHeader);

    if (!token || !this.isApiKey(token)) {
      throw new Error('A Bot Service API key is required');
    }

    const apiKey = await this.apiKeyAppService.findByRawSecret(token);

    if (!apiKey)
      throw new Error('Invalid Bot Service API key');

    await this.assertBotDeliverySessionActive(apiKey.userId, apiKey.id);
    await this.apiKeyAppService.updateLastUsedAt(apiKey.id);

    return {
      kind: 'bot_delivery',
      serviceUserId: apiKey.userId,
      apiKeyId: apiKey.id,
      platform,
    };
  }

  public async assertBotDeliverySessionActive(serviceUserId: string, apiKeyId: string): Promise<void> {
    const [user, apiKey] = await Promise.all([
      this.userService.findByUserId(serviceUserId),
      this.apiKeyAppService.findById(apiKeyId),
    ]);

    if (user?.status !== 'active'
      || user.type !== 'service'
      || user.servicePurpose !== 'bot'
      || apiKey?.userId !== serviceUserId
      || apiKey.authorizationMode !== 'scoped'
      || apiKey.revokedAt
      || !apiKey.capabilities?.includes('bot:receive-deliveries')) {
      throw new Error('Bot delivery authority is no longer active');
    }
  }

  private extractToken(
    authorizationHeader?: string,
    routeSpecificQueryToken?: string,
    cookieHeader?: string
  ): string | undefined {
    if (routeSpecificQueryToken)
      return routeSpecificQueryToken;

    if (authorizationHeader) {
      const parts = authorizationHeader.split(' ');

      if (parts.length === 2 && parts[0] === 'Bearer') {
        return parts[1];
      }
    }

    return this.extractCookieToken(cookieHeader);
  }

  private extractAuthorizationToken(authorizationHeader?: string): string | undefined {
    if (!authorizationHeader)
      return undefined;

    const [scheme, token, ...remaining] = authorizationHeader.trim().split(/\s+/);

    return scheme === 'Bearer' && token && remaining.length === 0 ? token : undefined;
  }

  private extractCookieToken(cookieHeader?: string): string | undefined {
    if (!cookieHeader) {
      return undefined;
    }

    const cookieEntries = cookieHeader.split(';');

    for (const entry of cookieEntries) {
      const trimmedEntry = entry.trim();

      if (!trimmedEntry) {
        continue;
      }

      const separatorIndex = trimmedEntry.indexOf('=');

      if (separatorIndex === -1) {
        continue;
      }

      const key = trimmedEntry.slice(0, separatorIndex).trim();

      if (!ACCESS_TOKEN_COOKIE_NAMES.has(key)) {
        continue;
      }

      const rawValue = trimmedEntry.slice(separatorIndex + 1).trim();

      if (!rawValue) {
        return undefined;
      }

      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }

    return undefined;
  }

  private isApiKey(token: string): boolean {
    return token.startsWith("sk-gaia");
  }

  private async validateApiKey(token: string): Promise<string> {
    const storedApiKey = await this.apiKeyAppService.findByRawSecret(token);

    if (!storedApiKey) {
      throw new Error('Unauthorized: Invalid API Key');
    }
    if (storedApiKey.authorizationMode === 'scoped') {
      throw new Error('Unauthorized: Scoped API keys are not valid for WebSocket access');
    }

    const user = await this.userService.findByUserId(storedApiKey.userId);

    if (user?.status !== 'active') {
      throw new Error('Unauthorized: User not found');
    }

    await this.apiKeyAppService.updateLastUsedAt(storedApiKey.id);

    return user.id;
  }

  private validateBearerTokenClaims(token: string): any {
    const validationResult = this.tokenService.validateBearerToken(token);

    if (!validationResult.isValid) {
      throw new Error('Invalid token');
    }

    return validationResult.decoded;
  }

  private extractSubject(claims: any): string {
    if (typeof claims?.sub !== "string" || claims.sub.length === 0) {
      throw new Error("Invalid token subject");
    }

    return claims.sub;
  }

  private async requireCurrentUserSession(userId: string, tokenVersion: unknown) {
    const user = await this.userService.findByUserId(userId);

    if (user?.status !== 'active' || !hasCurrentAuthSessionVersion(tokenVersion, user.authSessionVersion)) {
      throw new Error('Session is no longer active');
    }

    return user;
  }

  private async validateDelegatedActor(claims: any): Promise<{ serviceUserId: string; apiKeyId: string } | null> {
    const actor = claims.act;
    const serviceUserId = actor && typeof actor === 'object' && typeof actor.sub === 'string'
      ? actor.sub
      : undefined;
    const apiKeyId = actor && typeof actor === 'object' && typeof actor.api_key_id === 'string'
      ? actor.api_key_id
      : undefined;

    if (!serviceUserId || !apiKeyId)
      return null;

    return await this.externalSessionExchangeService.isDelegatedActorActive(serviceUserId, apiKeyId)
      ? { serviceUserId, apiKeyId }
      : null;
  }
}
