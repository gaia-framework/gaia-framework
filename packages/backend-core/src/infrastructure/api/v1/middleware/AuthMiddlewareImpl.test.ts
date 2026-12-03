import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp from "node-mocks-http";
import { AuthMiddlewareImpl } from "./AuthMiddlewareImpl.js";
import { TokenService } from "../../../../shared/interfaces/TokenService.js";
import { ApiKeyAppService } from "../../../../modules/auth/application/services/api-keys/ApiKeyAppService.js";
import { UserService } from "../../../../modules/user/domain/services/UserService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { TokenServiceImpl } from "../../../../modules/auth/infrastructure/services/TokenServiceImpl.js";
import { ApiKeyAppServiceImpl } from "../../../../modules/auth/application/services/api-keys/ApiKeyAppServiceImpl.js";
import { UserServiceImpl } from "../../../../modules/user/domain/services/UserServiceImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import type { ExternalSessionExchangeService } from "../../../../modules/auth/application/services/external-sessions/ExternalSessionExchangeService.js";
import type { AuthorizationSessionService } from '../../../../modules/auth/application/services/sessions/AuthorizationSessionService.js';
import { BrowserSessionCookieService } from '../../../../modules/auth/infrastructure/api/v1/services/BrowserSessionCookieService.js';
import type { MicrosoftIdentityGateway } from '../../../../modules/auth/application/ports/MicrosoftIdentityGateway.js';

describe("AuthMiddlewareImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let tokenService: sinon.SinonStubbedInstance<TokenService>;
  let apiKeyAppService: sinon.SinonStubbedInstance<ApiKeyAppService>;
  let userService: sinon.SinonStubbedInstance<UserService>;
  let externalSessionExchangeService: {
    exchange: sinon.SinonStub;
    isDelegatedActorActive: sinon.SinonStub;
  };
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let middleware: AuthMiddlewareImpl;
  let authorizationSessions: sinon.SinonStubbedInstance<AuthorizationSessionService>;
  let browserCookies: sinon.SinonStubbedInstance<BrowserSessionCookieService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    tokenService = sandbox.createStubInstance<TokenService>(TokenServiceImpl);
    apiKeyAppService = sandbox.createStubInstance<ApiKeyAppService>(ApiKeyAppServiceImpl);
    userService = sandbox.createStubInstance<UserService>(UserServiceImpl);
    externalSessionExchangeService = {
      exchange: sandbox.stub(),
      isDelegatedActorActive: sandbox.stub(),
    };
    loggerService = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    configService = sandbox.createStubInstance<ConfigService>(ConfigService);
    authorizationSessions = { create: sandbox.stub(), rotate: sandbox.stub(), revokeByRefreshToken: sandbox.stub(), validateActive: sandbox.stub().resolves(true),
      list: sandbox.stub(), revoke: sandbox.stub(), revokeOthers: sandbox.stub(), revokeAll: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<AuthorizationSessionService>;
    browserCookies = sandbox.createStubInstance(BrowserSessionCookieService);
    browserCookies.access.callsFake((req: any) => req.cookies?.accessToken);

    configService.get.withArgs("auth.providers.msentra").returns({
      appRegistrationTenantId: "tenant-id",
      appClientId: "app-client-id",
    });

    // AuthMiddlewareImpl constructs the MS Entra bearer verifier eagerly.
    // Provide the minimum config needed so tests can focus on auth token behavior.
    configService.getString.withArgs("auth.providers.msentra.appRegistrationTenantId").returns("tenant-id");
    configService.getString.withArgs("auth.providers.msentra.appClientId").returns("app-client-id");
    configService.getString.withArgs("auth.providers.msentra.msaTenantId").returns("msa-tenant-id");
    configService.getOptionalBoolean
      .withArgs("auth.providers.msentra.enforceScopes")
      .returns(false);
    configService.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-api');

    middleware = new AuthMiddlewareImpl(
      tokenService,
      apiKeyAppService,
      userService,
      externalSessionExchangeService as unknown as ExternalSessionExchangeService,
      loggerService,
      configService,
      authorizationSessions,
      browserCookies,
      {
        policy: {
          enabled: true,
          appClientId: 'app-client-id',
          appRegistrationTenantId: '00000000-0000-4000-8000-000000000001',
          organizationTenantPolicy: { mode: 'single', allowedTenantIds: [] },
          enablePersonalAccounts: false,
          requiredDelegatedScopes: ['api.access'],
          authority: 'https://login.microsoftonline.com/00000000-0000-4000-8000-000000000001',
        },
        verifyHumanCredential: sandbox.stub(),
        isSessionAllowed: sandbox.stub().returns(true),
      } as MicrosoftIdentityGateway,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("prefers the explicit bearer token over a cookie token", async () => {
    const req = nodeMocksHttp.createRequest({
      headers: {
        authorization: "Bearer fresh-token",
      },
      cookies: {
        accessToken: "stale-cookie-token",
      },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();

    tokenService.validateBearerToken.callsFake((token?: string) => {
      if (token === "fresh-token") {
        return {
          isValid: true,
          decoded: {
            sub: "user-2", token_use: 'access', aud: 'gaia-api', sid: 'session-2', azp: 'gaia-web',
            scope: 'openid profile offline_access', auth_time: 1, amr: ['password'], acr: 'baseline',
            gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
          },
        };
      }

      return {
        isValid: false,
      };
    });

    userService.findByUserId.withArgs("user-2").resolves({
      id: "user-2",
      email: "user2@example.com",
      name: "User Two",
      status: "active",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      role: "admin",
      type: "user",
      authSessionVersion: 0,
    });

    await middleware.authenticate(req as any, res as any, next as any);

    sinon.assert.calledOnceWithExactly(tokenService.validateBearerToken, "fresh-token");
    sinon.assert.calledOnceWithExactly(userService.findByUserId, "user-2");
    sinon.assert.calledOnce(next);
    expect((req as any).userId).to.equal("user-2");
  });

  it('allows authorization-session management only for human bearer sessions', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer access-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1', token_use: 'access', aud: 'gaia-api', sid: 'session-1', azp: 'gaia-web',
        scope: 'openid profile offline_access', auth_time: 1, amr: ['password'], acr: 'baseline',
        gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
      },
    });
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', role: 'user', type: 'user', authSessionVersion: 0,
      createdAt: new Date(), updatedAt: new Date(),
    });

    await middleware.authenticateHumanSession(req as any, res as any, next as any);

    sinon.assert.calledOnce(next);
    expect((req as any).sessionId).to.equal('session-1');
  });

  it('rejects API keys from authorization-session management', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-user' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    apiKeyAppService.findByRawSecret.resolves({
      id: 'key-1', userId: 'user-1', name: 'key', hashedSecret: 'hash', createdAt: new Date(),
    });
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', role: 'user', type: 'user',
      createdAt: new Date(), updatedAt: new Date(),
    });

    await middleware.authenticateHumanSession(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(next);
  });

  it('honors the configured access-token audience', async () => {
    configService.getOptionalString.withArgs('auth.accessTokens.audience').returns('gaia-custom-api');
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer access-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1', token_use: 'access', aud: 'gaia-custom-api', sid: 'session-1', azp: 'gaia-web',
        scope: 'openid profile offline_access', auth_time: 1, amr: ['password'], acr: 'baseline',
        gaiaAssuranceLevel: 'baseline', gaiaSessionVersion: 0,
      },
    });
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', role: 'user', type: 'user', authSessionVersion: 0,
      createdAt: new Date(), updatedAt: new Date(),
    });

    await middleware.authenticate(req as any, res as any, next as any);

    sinon.assert.calledOnce(next);
  });

  it('hydrates assurance claims from a bearer token', async () => {
    const req = nodeMocksHttp.createRequest({
      headers: {
        authorization: 'Bearer passkey-token',
      },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();

    tokenService.validateBearerToken.withArgs('passkey-token').returns({
      isValid: true,
      decoded: {
        sub: 'user-9',
        iat: Math.floor(Date.now() / 1000),
        gaiaAssuranceLevel: 'phishing_resistant',
        amr: ['passkey'],
        token_use: 'access',
        aud: 'gaia-api',
        sid: 'session-9',
        azp: 'gaia-web',
        scope: 'openid profile offline_access',
        auth_time: 1,
        acr: 'phishing_resistant',
        gaiaSessionVersion: 0,
      },
    } as any);
    userService.findByUserId.withArgs('user-9').resolves({
      id: 'user-9',
      email: 'user9@example.com',
      name: 'User Nine',
      status: 'active',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      role: 'owner',
      type: 'user',
      authSessionVersion: 0,
    });

    await middleware.authenticate(req as any, res as any, next as any);

    expect((req as any).sessionLevel).to.equal('phishing_resistant');
    expect((req as any).satisfiedMethods).to.deep.equal(['passkey']);
    expect((req as any).satisfiedLevels).to.deep.equal(['phishing_resistant']);
    sinon.assert.calledOnce(next);
  });

  it('rejects local agent scoped tokens for normal API authentication', async () => {
    const req = nodeMocksHttp.createRequest({
      headers: {
        authorization: 'Bearer local-agent-token',
      },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();

    tokenService.validateBearerToken.withArgs('local-agent-token').returns({
      isValid: true,
      decoded: {
        sub: 'user-9',
        token_use: 'local_agent',
        aud: 'gaia.local_agent',
        scope: 'local_agent.connect',
        local_agent_session_id: 'session-1',
      },
    } as any);

    await middleware.authenticate(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(userService.findByUserId);
    sinon.assert.notCalled(next);
  });

  it('rejects a bearer token after the user authentication session version advances', async () => {
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: 'Bearer stale-token' },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.withArgs('stale-token').returns({
      isValid: true,
      decoded: { sub: 'user-1', gaiaSessionVersion: 2 },
    } as any);
    userService.findByUserId.withArgs('user-1').resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(),
      role: 'user', type: 'user', authSessionVersion: 3,
    });

    await middleware.authenticate(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(next);
  });

  it('rejects bearer tokens that predate typed authorization sessions', async () => {
    const req = nodeMocksHttp.createRequest({
      headers: { authorization: 'Bearer legacy-token' },
    });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.withArgs('legacy-token').returns({
      isValid: true,
      decoded: { sub: 'user-1' },
    } as any);
    userService.findByUserId.withArgs('user-1').resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(),
      role: 'user', type: 'user', authSessionVersion: 0,
    });

    await middleware.authenticate(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(next);
  });

  it('rejects a scoped bot key on ordinary authenticated routes', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-scoped' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    apiKeyAppService.findByRawSecret.resolves({
      id: 'key-1', userId: 'bot-1', name: 'bot', hashedSecret: 'hash', createdAt: new Date(),
      authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'],
    });

    await middleware.authenticate(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(userService.findByUserId);
    sinon.assert.notCalled(next);
  });

  it('accepts an active bot service key with the required capability', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-scoped' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    apiKeyAppService.findByRawSecret.resolves({
      id: 'key-1', userId: 'bot-1', name: 'bot', hashedSecret: 'hash', createdAt: new Date(),
      authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'],
    });
    userService.findByUserId.resolves({
      id: 'bot-1', name: 'Bot', status: 'active', createdAt: new Date(), updatedAt: new Date(),
      role: 'user', type: 'service', servicePurpose: 'bot',
    });

    await middleware.authenticateScopedApiKey(['bot:exchange-external-user'])(req as any, res as any, next as any);

    expect((req as any).apiKeyId).to.equal('key-1');
    sinon.assert.calledOnce(next);
  });

  it('rejects a full service key on scoped bot routes', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-full' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    apiKeyAppService.findByRawSecret.resolves({
      id: 'key-2', userId: 'service-1', name: 'service', hashedSecret: 'hash', createdAt: new Date(),
      authorizationMode: 'full', capabilities: [],
    });

    await middleware.authenticateScopedApiKey(['bot:exchange-external-user'])(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(next);
  });

  it('rejects a normal browser session on scoped-key-only routes with 403', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer user-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1', gaiaAssuranceLevel: 'baseline', token_use: 'access', aud: 'gaia-api',
        sid: 'session-1', azp: 'gaia-web', scope: 'openid profile offline_access', auth_time: 1,
        amr: ['password'], acr: 'baseline', gaiaSessionVersion: 0,
      },
    } as any);
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(), role: 'user', type: 'user', authSessionVersion: 0,
    });

    await middleware.authenticateScopedApiKey(['bot:exchange-external-user'])(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(next);
  });

  it('does not let a delegated bot-user token replace the scoped key for link operations', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer delegated-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1', act: { sub: 'bot-1', api_key_id: 'key-1' }, token_use: 'external_service_session',
        gaiaAssuranceLevel: 'baseline',
      },
    } as any);
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(), role: 'user', type: 'user',
    });
    externalSessionExchangeService.isDelegatedActorActive.resolves(true);

    await middleware.authenticateSessionOrScopedApiKey(['bot:create-link-token'])(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(next);
  });

  it('rejects a personal full API key on first-party link-token routes', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { 'x-api-key': 'sk-gaia-personal' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    apiKeyAppService.findByRawSecret.resolves({
      id: 'key-personal', userId: 'user-1', name: 'personal', hashedSecret: 'hash', createdAt: new Date(),
      authorizationMode: 'full', capabilities: [],
    });
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(), role: 'user', type: 'user',
    });

    await middleware.authenticateSessionOrScopedApiKey(['bot:create-link-token'])(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(403);
    sinon.assert.notCalled(next);
  });

  it('rejects a delegated token as soon as its issuing credential is revoked', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer delegated-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1', act: { sub: 'bot-1', api_key_id: 'revoked-key' },
        token_use: 'external_service_session', gaiaAssuranceLevel: 'baseline',
      },
    } as any);
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(), role: 'user', type: 'user',
    });
    externalSessionExchangeService.isDelegatedActorActive.resolves(false);

    await middleware.authenticate(req as any, res as any, next as any);

    expect(res.statusCode).to.equal(401);
    sinon.assert.notCalled(next);
  });

  it('carries the delegated bot service and provider into request authority', async () => {
    const req = nodeMocksHttp.createRequest({ headers: { authorization: 'Bearer delegated-token' } });
    const res = nodeMocksHttp.createResponse();
    const next = sandbox.stub();
    tokenService.validateBearerToken.returns({
      isValid: true,
      decoded: {
        sub: 'user-1',
        act: { sub: 'bot-1', api_key_id: 'key-1' },
        token_use: 'external_service_session',
        gaiaExternalProvider: 'slack',
        gaiaAssuranceLevel: 'baseline',
      },
    } as any);
    userService.findByUserId.resolves({
      id: 'user-1', status: 'active', createdAt: new Date(), updatedAt: new Date(), role: 'user', type: 'user',
    });
    externalSessionExchangeService.isDelegatedActorActive.resolves(true);

    await middleware.authenticate(req as any, res as any, next as any);

    sinon.assert.calledOnce(next);
    expect((req as any).actorServiceUserId).to.equal('bot-1');
    expect((req as any).actorApiKeyId).to.equal('key-1');
    expect((req as any).actorExternalProvider).to.equal('slack');
  });
});
