import { adminCliActions } from '../../../domain/models/AdminCliActions.js';
import { apiPathPrefix, withoutTrailingSlashes } from '../../../../../config/apiPathPrefix.js';
import crypto from 'node:crypto';
import { appleLoginReturn } from './AppleAppCallback.js';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import AuthTypes from '../../../infrastructure/di/types.js';
import { AuthTokenAppService } from '../tokens/AuthTokenAppService.js';
import { AuthAppService } from '../auth/AuthAppService.js';
import {
  AuthorizeCliOAuthInput,
  AuthorizeCliOAuthResult,
  CliOAuthService,
  CompleteCliOperationAuthorizationInput,
  ExchangeCliOAuthCodeInput,
  ExchangeCliOperationAuthorizationInput,
  StartCliOperationAuthorizationInput,
} from './CliOAuthService.js';
import UserTypes from '../../../../user/infrastructure/di/types.js';
import { UserService } from '../../../../user/domain/services/UserService.js';
import type { User } from '../../../../user/domain/models/User.js';
import type { AuthTokenMetadata } from '../../../domain/models/AuthToken.js';
import type { AssuranceAction, AssuranceLevel, AssuranceMethod } from '../../../../../core/domain/models/Assurance.js';
import { deriveAssurancePrincipalClass } from '../../../../../core/domain/models/Assurance.js';
import type { AssuranceEvaluationService } from '../../../../../core/domain/ports/services/assurance/AssuranceEvaluationService.js';
import type { SecurityEventService } from '../../../../../core/domain/ports/services/security/SecurityEventService.js';
import type { OAuthAuthorizationCodeRepository } from '../../../domain/ports/repositories/OAuthAuthorizationCodeRepository.js';
import type { AuthorizationSessionRepository } from '../../../domain/ports/repositories/AuthorizationSessionRepository.js';
import type { MicrosoftIdentityGateway } from '../../ports/MicrosoftIdentityGateway.js';

const CODE_TTL_MS = 5 * 60 * 1000;
const OPERATION_VERIFICATION_TTL_MS = 5 * 60 * 1000;
const CODE_BYTES = 32;

const nativePlatforms = new Map([
  ['gaia-ios', 'ios'],
  ['gaia-android', 'android'],
  ['gaia-winui', 'windows'],
]);

const PUBLIC_CLIENTS = {
  'gaia-cli': { scope: 'cli', administratorOnly: false },
  'gaia-admin-cli': { scope: 'admin_cli', administratorOnly: true },
  'gaia-android': { scope: 'openid', administratorOnly: false },
  'gaia-winui': { scope: 'openid', administratorOnly: false },
  'gaia-ios': { scope: 'openid', administratorOnly: false },
} as const;

const ADMIN_CLI_ACTIONS = new Set<AssuranceAction>(adminCliActions);

type PublicClientId = keyof typeof PUBLIC_CLIENTS;
type CliTokenPurpose = NonNullable<AuthTokenMetadata['tokenPurpose']>;

@injectable()
export class CliOAuthServiceImpl implements CliOAuthService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(AuthTypes.AuthTokenAppService) private readonly authTokenAppService: AuthTokenAppService,
    @inject(AuthTypes.AuthAppService) private readonly authAppService: AuthAppService,
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(CoreTypes.AssuranceEvaluationService) private readonly assuranceEvaluationService: AssuranceEvaluationService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEventService: SecurityEventService,
    @inject(AuthTypes.OAuthAuthorizationCodeRepository) private readonly oauthAuthorizationCodeRepository: OAuthAuthorizationCodeRepository,
    @inject(AuthTypes.AuthorizationSessionRepository) private readonly authorizationSessions: AuthorizationSessionRepository,
    @inject(AuthTypes.MicrosoftIdentityGateway) private readonly microsoftIdentityGateway: MicrosoftIdentityGateway,
  ) {}

  async authorize(input: AuthorizeCliOAuthInput): Promise<AuthorizeCliOAuthResult> {
    const validationError = this.validateAuthorizeRequest(input);
    if (validationError) return { error: validationError, status: 400 };
    if (!input.userId || !input.sourceSessionId || input.loginMethod || input.prompt === 'login') {
      return { loginRedirect: this.buildLoginRedirect(input) };
    }

    const user = await this.requireEligibleUser(input.userId, input.clientId);
    if (!user) return this.denyAuthorization(input);

    const sourceSession = await this.authorizationSessions.findById(input.sourceSessionId);
    if (sourceSession?.userId !== user.id
      || !this.microsoftIdentityGateway.isSessionAllowed(sourceSession)) {
      return this.denyAuthorization(input);
    }
    const code = this.createOpaqueCode();
    await this.oauthAuthorizationCodeRepository.create({
      id: crypto.randomUUID(),
      userId: user.id,
      sourceSessionId: input.sourceSessionId,
      codeHash: this.hashAuthorizationCode(code),
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: 'S256',
      scopes: this.parseScopes(input.scope),
      assuranceLevel: input.assuranceLevel ?? 'baseline',
      authenticationMethods: input.authMethods ?? ['oauth'],
      authenticationProvider: sourceSession.authenticationProvider,
      authenticationAccountType: sourceSession.authenticationAccountType,
      authenticationTenantId: sourceSession.authenticationTenantId,
      authenticatedAt: input.authenticatedAt ?? new Date(),
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      createdAt: new Date(),
    });
    await this.recordSecurityEvent('cli_oauth_authorization_created', user.id, input.ip, input.userAgent, {
      clientId: input.clientId,
      outcomeCategory: 'created',
    });

    return { redirectTo: this.buildCallbackRedirect(input, { code }) };
  }

  async exchangeCode(input: ExchangeCliOAuthCodeInput): Promise<unknown> {
    this.validateExchangeRequest(input);
    const record = await this.oauthAuthorizationCodeRepository.findByHash(this.hashAuthorizationCode(input.code));
    if (!record || record.consumedAt || record.expiresAt <= new Date()) throw new OAuthExchangeError(400, 'invalid_grant');
    await this.requireMatchingAuthorizationCode(input, record);
    const user = await this.requireEligibleUser(record.userId, input.clientId);
    if (!user) throw new OAuthExchangeError(401, 'unauthorized');
    const sourceSession = await this.authorizationSessions.findById(record.sourceSessionId);
    if (!sourceSession || !this.microsoftIdentityGateway.isSessionAllowed(sourceSession)) {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }

    if (!await this.oauthAuthorizationCodeRepository.consume(record.id, new Date())) {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }
    await this.recordSecurityEvent('cli_oauth_authorization_exchanged', user.id, input.ip, input.userAgent, {
      clientId: input.clientId,
      outcomeCategory: 'exchanged',
    });
    return this.authAppService.generateTokens(user.id, {
      assuranceLevel: record.assuranceLevel,
      authMethods: record.authenticationMethods,
      clientId: input.clientId,
      authenticatedAt: record.authenticatedAt,
      scopes: record.scopes,
      authenticationProvider: record.authenticationProvider,
      authenticationAccountType: record.authenticationAccountType,
      authenticationTenantId: record.authenticationTenantId,
    });
  }

  async startOperationAuthorization(input: StartCliOperationAuthorizationInput) {
    if (input.clientId !== 'gaia-admin-cli' || !ADMIN_CLI_ACTIONS.has(input.action)) {
      throw new OAuthExchangeError(403, 'unauthorized_client');
    }
    if (!this.isLoopbackRedirectUri(input.redirectUri)
      || input.codeChallengeMethod !== 'S256'
      || !input.codeChallenge
      || !input.state) {
      throw new OAuthExchangeError(400, 'invalid_request');
    }
    if (!await this.requireEligibleUser(input.userId, input.clientId)) {
      throw new OAuthExchangeError(403, 'unauthorized');
    }

    const requestId = this.createOpaqueCode();
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    await this.authTokenAppService.create({
      userId: input.userId,
      tokenHash: this.hashOpaqueToken(requestId),
      type: 'cli_operation_authorization',
      expiresAt,
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        tokenPurpose: 'operation_request',
        clientId: input.clientId,
        requestedAction: input.action,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        codeChallengeMethod: input.codeChallengeMethod,
        state: input.state,
      },
    });
    await this.recordSecurityEvent('cli_operation_authorization_started', input.userId, input.ip, input.userAgent, {
      clientId: input.clientId,
      action: input.action,
      outcomeCategory: 'started',
    });

    const frontendBaseUrl = withoutTrailingSlashes(this.configService.getString('frontendBaseUrl'));
    const authorizationUrl = new URL(`${frontendBaseUrl}/cli/authorize-operation`);
    authorizationUrl.searchParams.set('request', requestId);
    return { requestId, authorizationUrl: authorizationUrl.toString(), expiresIn: Math.floor(CODE_TTL_MS / 1000) };
  }

  async getOperationAuthorization(requestId: string, userId: string) {
    const record = await this.requireCodeRecord(requestId, 'operation_request');
    if (record.userId !== userId || !record.metadata?.requestedAction) {
      throw new OAuthExchangeError(404, 'not_found');
    }
    const action = this.toAdminCliAction(record.metadata.requestedAction);
    if (!action) throw new OAuthExchangeError(404, 'not_found');
    return { action, expiresAt: record.expiresAt.toISOString() };
  }

  async completeOperationAuthorization(input: CompleteCliOperationAuthorizationInput): Promise<{ redirectTo: string }> {
    const record = await this.requireCodeRecord(input.requestId, 'operation_request');
    const action = this.toAdminCliAction(record.metadata?.requestedAction);
    if (!action || record.userId !== input.userId || !await this.requireEligibleUser(input.userId, 'gaia-admin-cli')) {
      throw new OAuthExchangeError(403, 'unauthorized');
    }

    const user = await this.userService.findByUserId(input.userId);
    if (!user) throw new OAuthExchangeError(403, 'unauthorized');
    const assurance = this.assuranceEvaluationService.evaluate(action, {
      userId: input.userId,
      principalClass: deriveAssurancePrincipalClass(user),
      role: user.role,
      userType: user.type,
      authType: input.authType,
      authIssuedAt: input.authenticatedAt ?? input.authIssuedAt,
      sessionLevel: input.assuranceLevel,
      satisfiedMethods: input.authMethods,
      satisfiedLevels: input.assuranceLevel ? [input.assuranceLevel] : undefined,
    });

    if (!assurance.satisfied && !input.passkeyVerificationToken) {
      throw new OAuthExchangeError(403, 'assurance_required', {
        action,
        requiredLevel: assurance.requiredLevel,
        currentLevel: assurance.currentLevel,
        reason: assurance.reason,
        maxAgeMinutes: this.configService.getOptionalNumber('auth.assurance.recentAuthMaxAgeMinutes') ?? 15,
      });
    }
    if (!assurance.satisfied) {
      await this.consumePasskeyVerification(input.passkeyVerificationToken, input.userId, action, input.ip, input.userAgent);
    }

    await this.consumeOAuthArtifact(record.id, input.ip, input.userAgent);
    const code = this.createOpaqueCode();
    await this.authTokenAppService.create({
      userId: input.userId,
      tokenHash: this.hashOpaqueToken(code),
      type: 'cli_operation_authorization',
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        tokenPurpose: 'operation_code',
        operationRequestId: record.id,
        clientId: record.metadata?.clientId,
        requestedAction: action,
        redirectUri: record.metadata?.redirectUri,
        codeChallenge: record.metadata?.codeChallenge,
        codeChallengeMethod: 'S256',
      },
    });
    await this.recordSecurityEvent(
      'cli_operation_authorization_completed',
      input.userId,
      input.ip,
      input.userAgent,
      {
        clientId: 'gaia-admin-cli',
        action,
        outcomeCategory: 'completed',
      },
    );
    return {
      redirectTo: this.buildCallbackRedirect({ redirectUri: record.metadata!.redirectUri!, state: record.metadata?.state }, { code }),
    };
  }

  async exchangeOperationAuthorization(input: ExchangeCliOperationAuthorizationInput) {
    this.validateExchangeRequest(input);
    if (input.clientId !== 'gaia-admin-cli') throw new OAuthExchangeError(400, 'invalid_client');
    const record = await this.requireCodeRecord(input.code, 'operation_code');
    await this.requireMatchingCode(input, record.metadata ?? {});
    if (!record.userId || !await this.requireEligibleUser(record.userId, input.clientId)) {
      throw new OAuthExchangeError(403, 'unauthorized');
    }
    const action = this.toAdminCliAction(record.metadata?.requestedAction);
    if (!action) throw new OAuthExchangeError(400, 'invalid_grant');
    await this.consumeOAuthArtifact(record.id, input.ip, input.userAgent);

    const verificationToken = this.createOpaqueCode();
    await this.authTokenAppService.create({
      userId: record.userId,
      tokenHash: this.hashOpaqueToken(verificationToken),
      type: 'cli_operation_authorization',
      expiresAt: new Date(Date.now() + OPERATION_VERIFICATION_TTL_MS),
      requestedIp: input.ip,
      requestedUserAgent: input.userAgent,
      usedAt: null,
      revokedAt: null,
      consumedIp: null,
      consumedUserAgent: null,
      metadata: {
        tokenPurpose: 'operation_verification',
        operationRequestId: record.metadata?.operationRequestId,
        clientId: input.clientId,
        requestedAction: action,
      },
    });
    await this.recordSecurityEvent('cli_operation_authorization_exchanged', record.userId, input.ip, input.userAgent, {
      clientId: input.clientId,
      action,
      outcomeCategory: 'exchanged',
    });
    return { verificationToken, action, expiresIn: Math.floor(OPERATION_VERIFICATION_TTL_MS / 1000) };
  }

  private validateAuthorizeRequest(input: AuthorizeCliOAuthInput): string | undefined {
    const client = this.getClient(input.clientId);
    if (!client) return 'invalid_client';
    if (input.responseType !== 'code') return 'unsupported_response_type';
    if (!this.isAllowedRedirectUri(input.clientId, input.redirectUri)) return 'invalid_redirect_uri';
    if (input.codeChallengeMethod !== 'S256' || !input.codeChallenge) return 'invalid_pkce';
    if (input.nativeMode && !this.isSelfHostedClient(input.clientId, input.redirectUri)) return 'invalid_request';
    if (input.redirectUri === appleLoginReturn || input.nativeMode) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(input.codeChallenge)) return 'invalid_pkce';
      if (!input.state || input.state.length < 16 || input.state.length > 1024) return 'invalid_request';
    }
    const scopes = this.parseScopes(input.scope);
    if (!scopes.includes(client.scope) || scopes.some(scope => !this.allowedScopes(input.clientId).has(scope))) return 'invalid_scope';
    return undefined;
  }

  private validateExchangeRequest(input: ExchangeCliOAuthCodeInput | ExchangeCliOperationAuthorizationInput): void {
    if (input.grantType !== 'authorization_code') throw new OAuthExchangeError(400, 'unsupported_grant_type');
    if (!this.getClient(input.clientId) || !this.isAllowedRedirectUri(input.clientId, input.redirectUri)) {
      throw new OAuthExchangeError(400, 'invalid_client');
    }
    if (!this.isValidCodeVerifier(input.codeVerifier)) throw new OAuthExchangeError(400, 'invalid_request');
  }

  private async requireCodeRecord(code: string, purpose: CliTokenPurpose) {
    const record = await this.authTokenAppService.findByTokenHash(this.hashOpaqueToken(code), 'cli_operation_authorization');
    if (!record?.userId || record.metadata?.tokenPurpose !== purpose) {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }
    return record;
  }

  private async requireMatchingCode(
    input: ExchangeCliOAuthCodeInput | ExchangeCliOperationAuthorizationInput,
    metadata: AuthTokenMetadata,
  ): Promise<void> {
    if (metadata.clientId !== input.clientId
      || metadata.redirectUri !== input.redirectUri
      || metadata.codeChallengeMethod !== 'S256'
      || typeof metadata.codeChallenge !== 'string'
      || this.buildCodeChallenge(input.codeVerifier) !== metadata.codeChallenge) {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }
  }

  private async requireMatchingAuthorizationCode(
    input: ExchangeCliOAuthCodeInput,
    record: { clientId: string; redirectUri: string; codeChallenge: string; codeChallengeMethod: string },
  ): Promise<void> {
    if (record.clientId !== input.clientId
      || record.redirectUri !== input.redirectUri
      || record.codeChallengeMethod !== 'S256'
      || this.buildCodeChallenge(input.codeVerifier) !== record.codeChallenge) {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }
  }

  private async consumePasskeyVerification(
    token: string | undefined,
    userId: string,
    action: AssuranceAction,
    ip: string,
    userAgent: string,
  ): Promise<void> {
    if (!token) throw new OAuthExchangeError(403, 'assurance_required');
    const record = await this.authTokenAppService.findByTokenHash(this.hashOpaqueToken(token), 'passkey_step_up_verification');
    if (record?.userId !== userId || record.metadata?.requestedAction !== action) {
      throw new OAuthExchangeError(403, 'assurance_required');
    }
    try {
      await this.authTokenAppService.markUsed(record.id, ip, userAgent);
    } catch {
      throw new OAuthExchangeError(403, 'assurance_required');
    }
  }

  private async consumeOAuthArtifact(id: string, ip: string, userAgent: string): Promise<void> {
    try {
      await this.authTokenAppService.markUsed(id, ip, userAgent);
    } catch {
      throw new OAuthExchangeError(400, 'invalid_grant');
    }
  }

  private async requireEligibleUser(userId: string, clientId: string): Promise<User | undefined> {
    const user = await this.userService.findByUserId(userId);
    if (user?.status !== 'active') return undefined;
    const client = this.getClient(clientId);
    if (!client) return undefined;
    if (client.administratorOnly && user.role !== 'admin' && user.role !== 'owner') return undefined;
    return user;
  }

  private buildLoginRedirect(input: AuthorizeCliOAuthInput): string {
    const frontendBaseUrl = withoutTrailingSlashes(this.configService.getString('frontendBaseUrl'));
    const apiBaseUrl = withoutTrailingSlashes(this.configService.getString('apiBaseUrl'));
    const apiBasePath = apiPathPrefix(this.configService.getString('apiBasePath'));
    const authorizeUrl = new URL(`${apiBaseUrl}${apiBasePath}/oauth/authorize`);
    for (const [key, value] of Object.entries({
      client_id: input.clientId,
      response_type: input.responseType,
      redirect_uri: input.redirectUri,
      code_challenge: input.codeChallenge,
      code_challenge_method: input.codeChallengeMethod,
      scope: input.scope,
      state: input.state,
      native_mode: input.nativeMode,
    })) {
      if (value) authorizeUrl.searchParams.set(key, value);
    }
    const loginUrl = new URL(`${frontendBaseUrl}/login`);
    loginUrl.searchParams.set('redirect', authorizeUrl.toString());
    if (input.prompt === 'login') {
      loginUrl.searchParams.set('prompt', 'login');
      loginUrl.searchParams.set('native_oauth', '1');
    }
    if (input.loginMethod) {
      loginUrl.searchParams.set('login_method', input.loginMethod);
      loginUrl.searchParams.set('native_oauth', '1');
    }
    return loginUrl.toString();
  }

  private denyAuthorization(input: AuthorizeCliOAuthInput): AuthorizeCliOAuthResult {
    if (input.redirectUri !== appleLoginReturn && !input.nativeMode) return { error: 'unauthorized', status: 401 };
    return { redirectTo: this.buildCallbackRedirect(input, { error: 'access_denied' }) };
  }

  private buildCallbackRedirect({ redirectUri, state, nativeMode }: Pick<AuthorizeCliOAuthInput, 'redirectUri' | 'state' | 'nativeMode'>, result: { code: string } | { error: string }): string {
    const redirect = new URL(redirectUri);
    if (redirectUri === appleLoginReturn || nativeMode) {
      redirect.searchParams.set('iss', withoutTrailingSlashes(this.configService.getString('apiBaseUrl')));
    }

    for (const [key, value] of Object.entries(result)) {
      redirect.searchParams.set(key, value);
    }

    if (state) {
      redirect.searchParams.set('state', state);
    }

    return redirect.toString();
  }

  private isSelfHostedClient(clientId: string, redirectUri: string): boolean {
    if (clientId === 'gaia-winui') {
      const url = new URL(redirectUri);
      return redirectUri === `http://127.0.0.1:${url.port}/callback`;
    }

    if (clientId === 'gaia-ios') {
      return this.configService.getOptionalStringArray('auth.clients.mobile.ios.redirectUris')?.includes(redirectUri) === true;
    }
    return clientId === 'gaia-android';
  }

  private isLoopbackRedirectUri(value: string): boolean {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/callback' && Boolean(url.port);
    } catch {
      return false;
    }
  }

  private getClient(value: string) {
    const platform = nativePlatforms.get(value);
    if (platform && !this.configService.getOptionalStringArray('auth.clients.enabledNativeApps')?.includes(platform)) {
      return undefined;
    }

    return Object.hasOwn(PUBLIC_CLIENTS, value)
      ? PUBLIC_CLIENTS[value as PublicClientId]
      : undefined;
  }

  private isAllowedRedirectUri(clientId: string, redirectUri: string): boolean {
    if (clientId === 'gaia-android') {
      const configuredRedirectUris = this.configService.getOptionalStringArray(
        'auth.clients.mobile.android.redirectUris',
      ) ?? [];
      return configuredRedirectUris.includes(redirectUri);
    }
    if (clientId === 'gaia-ios') {
      if (redirectUri === appleLoginReturn) return true;
      const configuredRedirectUris = this.configService.getOptionalStringArray(
        'auth.clients.mobile.ios.redirectUris',
      ) ?? [];
      return configuredRedirectUris.includes(redirectUri);
    }
    return this.isLoopbackRedirectUri(redirectUri);
  }

  private allowedScopes(clientId: string): Set<string> {
    return clientId === 'gaia-cli' || clientId === 'gaia-admin-cli'
      ? new Set([PUBLIC_CLIENTS[clientId].scope])
      : new Set(['openid', 'profile', 'offline_access']);
  }

  private parseScopes(value?: string): string[] {
    return (value ?? '').split(/\s+/).map(scope => scope.trim()).filter(Boolean);
  }

  private createOpaqueCode(): string {
    return crypto.randomBytes(CODE_BYTES).toString('base64url');
  }

  private hashOpaqueToken(token: string): Buffer {
    return crypto.createHmac('sha256', this.configService.getString('auth.identityLinkTokenHmacKey')).update(token).digest();
  }

  private hashAuthorizationCode(code: string): string {
    return crypto.createHash('sha256').update(code).digest('hex');
  }

  private buildCodeChallenge(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
  }

  private isValidCodeVerifier(value: string): boolean {
    return /^[A-Za-z0-9._~-]{43,128}$/.test(value);
  }

  private toAssuranceLevel(value?: string): AssuranceLevel {
    return value === 'elevated' || value === 'phishing_resistant' ? value : 'baseline';
  }

  private toAuthMethods(value?: string[]): AssuranceMethod[] {
    return value?.length ? value : ['oauth'];
  }

  private toDate(value?: string): Date {
    const parsed = value ? new Date(value) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  private toAdminCliAction(value?: string): AssuranceAction | undefined {
    return value && ADMIN_CLI_ACTIONS.has(value as AssuranceAction)
      ? value as AssuranceAction
      : undefined;
  }

  private async recordSecurityEvent(
    eventType: string,
    userId: string,
    ip: string,
    userAgent: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.securityEventService.record({
      userId,
      eventType,
      severity: 'info',
      outcome: 'success',
      ip,
      userAgent,
      metadata,
    });
  }
}

export class OAuthExchangeError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}
