import chaiAsPromised from 'chai-as-promised';
import { use } from 'chai';
use(chaiAsPromised);
import { expect } from "chai";
import sinon from "sinon";
import { WebSocketAuthService } from "./WebSocketAuthService.js";
import { TokenService } from "../../../../shared/interfaces/TokenService.js";
import { TokenServiceImpl } from "../../../../modules/auth/infrastructure/services/TokenServiceImpl.js";
import { ApiKeyAppService } from "../../../../modules/auth/application/services/api-keys/ApiKeyAppService.js";
import { UserService } from "../../../../modules/user/domain/services/UserService.js";
import { ApiKeyAppServiceImpl } from "../../../../modules/auth/application/services/api-keys/ApiKeyAppServiceImpl.js";
import { UserServiceImpl } from "../../../../modules/user/domain/services/UserServiceImpl.js";
import { ApiKey } from "../../../../modules/auth/domain/models/ApiKey.js";
import { User } from "../../../../modules/user/domain/models/User.js";
import type { ExternalSessionExchangeService } from "../../../../modules/auth/application/services/external-sessions/ExternalSessionExchangeService.js";
import type { AuthorizationSessionService } from '../../../../modules/auth/application/services/sessions/AuthorizationSessionService.js';
import type { ConfigService } from '@gaia-framework/config';

const accessClaims = (sub: string) => ({
  sub,
  token_use: 'access',
  aud: 'gaia-api',
  sid: `session-${sub}`,
  azp: 'gaia-web',
  scope: 'openid profile offline_access',
  auth_time: 1,
  amr: ['password'],
  acr: 'baseline',
  gaiaAssuranceLevel: 'baseline',
  gaiaSessionVersion: 0,
});

describe("WebSocketAuthService", () => {
  let tokenService: sinon.SinonStubbedInstance<TokenService>;
  let apiKeyAppService: sinon.SinonStubbedInstance<ApiKeyAppService>;
  let userService: sinon.SinonStubbedInstance<UserService>;
  let externalSessionExchangeService: {
    exchange: sinon.SinonStub;
    isDelegatedActorActive: sinon.SinonStub;
  };
  let authService: WebSocketAuthService;
  let authorizationSessions: sinon.SinonStubbedInstance<AuthorizationSessionService>;
  let config: ConfigService;

  beforeEach(() => {
    tokenService = sinon.createStubInstance(TokenServiceImpl);
    apiKeyAppService = sinon.createStubInstance(ApiKeyAppServiceImpl);
    userService = sinon.createStubInstance(UserServiceImpl);
    userService.findByUserId.resolves({
      id: 'user123',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
      role: 'user',
      type: 'user',
      authSessionVersion: 0,
    });
    externalSessionExchangeService = {
      exchange: sinon.stub(),
      isDelegatedActorActive: sinon.stub(),
    };
    authorizationSessions = {
      create: sinon.stub(),
      rotate: sinon.stub(),
      revokeByRefreshToken: sinon.stub(),
      validateActive: sinon.stub().resolves(true),
      list: sinon.stub(),
      revoke: sinon.stub(),
      revokeOthers: sinon.stub(),
      revokeAll: sinon.stub()
    } as unknown as sinon.SinonStubbedInstance<AuthorizationSessionService>;
    config = { getOptionalString: sinon.stub().withArgs('auth.accessTokens.audience').returns('gaia-api') } as unknown as ConfigService;
    authService = new WebSocketAuthService(
      tokenService,
      apiKeyAppService,
      userService,
      externalSessionExchangeService as unknown as ExternalSessionExchangeService,
      authorizationSessions,
      config,
    );
  });

  describe("validateToken", () => {
    it("should throw if no authorization header or access token is provided", async () => {
      await expect(authService.validateToken(undefined, undefined)).to.be.rejectedWith("No token provided");
    });

    it("should extract token from Bearer authorization header and validate as bearer token", async () => {
      tokenService.validateBearerToken.returns({ isValid: true, decoded: accessClaims("user456") });
      const userId = await authService.validateToken("Bearer token456");

      expect(tokenService.validateBearerToken.calledWith("token456")).to.equal(true);
      expect(userId).to.equal("user456");
    });

    it("should throw if token is not provided after parsing header", async () => {
      await expect(authService.validateToken("Bearer", undefined)).to.be.rejectedWith("No token provided");
    });

    it("should throw if token is invalid", async () => {
      tokenService.validateBearerToken.returns({ isValid: false, decoded: {} });

      await expect(authService.validateToken("Bearer badtoken")).to.be.rejectedWith("Invalid token");
    });

    it("should extract token from the accessToken cookie when query and authorization are absent", async () => {
      tokenService.validateBearerToken.returns({ isValid: true, decoded: accessClaims("cookie-user") });

      const userId = await authService.validateToken(undefined, "foo=bar; gaia_access=cookie-token; theme=dark");

      expect(tokenService.validateBearerToken.calledWith("cookie-token")).to.equal(true);
      expect(userId).to.equal("cookie-user");
    });

    it("should prefer the authorization header over the cookie token", async () => {
      tokenService.validateBearerToken.returns({ isValid: true, decoded: accessClaims("header-user") });

      const userId = await authService.validateToken("Bearer header-token", "gaia_access=cookie-token");

      expect(tokenService.validateBearerToken.calledWith("header-token")).to.equal(true);
      expect(userId).to.equal("header-user");
    });

    it("should validate API key and return user id", async () => {
      const apiKey = "sk-gaia-abc";
      const storedApiKey: ApiKey = {
        userId: "serviceUser",
        id: "keyId",
        name: "Test Key",
        hashedSecret: "hashed",
        createdAt: new Date(),
      };
      const user: User = {
        id: "serviceUser",
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
        role: "user",
        type: "service"
      };
      apiKeyAppService.findByRawSecret.resolves(storedApiKey);
      userService.findByUserId.resolves(user);
      apiKeyAppService.updateLastUsedAt.resolves();

      const userId = await authService.validateToken(`Bearer ${apiKey}`);

      expect(apiKeyAppService.findByRawSecret.calledWith(apiKey)).to.equal(true);
      expect(userService.findByUserId.calledWith("serviceUser")).to.equal(true);
      expect(apiKeyAppService.updateLastUsedAt.calledWith("keyId")).to.equal(true);
      expect(userId).to.equal("serviceUser");
    });

    it("should throw if API key is invalid", async () => {
      const apiKey = "sk-gaia-invalid";
      apiKeyAppService.findByRawSecret.resolves(undefined);

      await expect(authService.validateToken(`Bearer ${apiKey}`)).to.be.rejectedWith("Unauthorized: Invalid API Key");
    });

    it("should throw if user for API key is not found", async () => {
      const apiKey = "sk-gaia-abc";
      const storedApiKey: ApiKey = {
        userId: "serviceUser",
        id: "keyId",
        name: "Test Key",
        hashedSecret: "hashed",
        createdAt: new Date()
      };
      apiKeyAppService.findByRawSecret.resolves(storedApiKey);
      userService.findByUserId.resolves(undefined);

      await expect(authService.validateToken(`Bearer ${apiKey}`)).to.be.rejectedWith("Unauthorized: User not found");
    });

    it("should reject local agent scoped tokens for normal websocket auth", async () => {
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: {
          sub: "user123",
          token_use: "local_agent",
          aud: "gaia.local_agent",
          scope: "local_agent.connect",
          local_agent_session_id: "session-1",
        },
      });

      await expect(authService.validateToken("Bearer local-agent-token")).to.be.rejectedWith("Local agent token is not valid for this WebSocket route");
    });

    it("should validate local agent scoped tokens for local agent websocket auth", async () => {
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: {
          sub: "user123",
          token_use: "local_agent",
          aud: "gaia.local_agent",
          scope: "local_agent.connect",
          local_agent_session_id: "session-1",
        },
      });

      const result = await authService.validateLocalAgentToken("Bearer local-agent-token");

      expect(result).to.deep.equal({
        kind: "local_agent",
        userId: "user123",
        localAgentSessionId: "session-1",
      });
    });

    it('honors the configured human access-token audience', async () => {
      (config.getOptionalString as sinon.SinonStub).withArgs('auth.accessTokens.audience').returns('gaia-custom-api');
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: { ...accessClaims('user123'), aud: 'gaia-custom-api' },
      });

      expect(await authService.validateToken('Bearer custom-audience-token')).to.equal('user123');
    });

    it('rejects stale bearer and local-agent session versions', async () => {
      userService.findByUserId.withArgs('user123').resolves({
        id: 'user123',
        status: 'active',
        role: 'user',
        type: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
        authSessionVersion: 2,
      });
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: { sub: 'user123', gaiaSessionVersion: 1 },
      });

      await expect(authService.validateToken('Bearer stale-token')).to.be.rejectedWith('Session is no longer active');

      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: {
          sub: 'user123',
          gaiaSessionVersion: 1,
          token_use: 'local_agent',
          aud: 'gaia.local_agent',
          scope: 'local_agent.connect',
          local_agent_session_id: 'session-1',
        },
      });

      await expect(authService.validateLocalAgentToken(undefined, 'stale-agent-token'))
        .to.be.rejectedWith('Session is no longer active');
    });

    it('validates the issuing bot credential for delegated websocket sessions', async () => {
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: {
          sub: 'user123',
          token_use: 'external_service_session',
          act: { sub: 'bot-1', api_key_id: 'key-1' },
        },
      });
      userService.findByUserId.withArgs('user123').resolves({
        id: 'user123',
        status: 'active',
        role: 'user',
        type: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      externalSessionExchangeService.isDelegatedActorActive.resolves(true);

      expect(await authService.validateUserToken('Bearer delegated-token')).to.deep.equal({
        kind: 'user',
        userId: 'user123',
        actorServiceUserId: 'bot-1',
        actorApiKeyId: 'key-1',
      });
    });

    it('rejects delegated websocket sessions after credential revocation', async () => {
      tokenService.validateBearerToken.returns({
        isValid: true,
        decoded: {
          sub: 'user123',
          token_use: 'external_service_session',
          act: { sub: 'bot-1', api_key_id: 'key-1' },
        },
      });
      userService.findByUserId.withArgs('user123').resolves({
        id: 'user123',
        status: 'active',
        role: 'user',
        type: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      externalSessionExchangeService.isDelegatedActorActive.resolves(false);

      await expect(authService.validateUserToken('Bearer delegated-token'))
        .to.be.rejectedWith('Delegated session is no longer active');
    });

    it('revalidates delegated actor and target-user authority after connection', async () => {
      externalSessionExchangeService.isDelegatedActorActive.resolves(true);
      userService.findByUserId.withArgs('user123').resolves({
        id: 'user123',
        status: 'active',
        role: 'user',
        type: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await authService.assertDelegatedSessionActive({
        userId: 'user123',
        actorServiceUserId: 'bot-1',
        actorApiKeyId: 'key-1',
      });

      sinon.assert.calledOnceWithExactly(
        externalSessionExchangeService.isDelegatedActorActive,
        'bot-1',
        'key-1',
      );
      sinon.assert.calledOnceWithExactly(userService.findByUserId, 'user123');
    });

    it('rejects an established delegated session after its key is revoked', async () => {
      externalSessionExchangeService.isDelegatedActorActive.resolves(false);
      userService.findByUserId.withArgs('user123').resolves({
        id: 'user123',
        status: 'active',
        role: 'user',
        type: 'user',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(authService.assertDelegatedSessionActive({
        userId: 'user123',
        actorServiceUserId: 'bot-1',
        actorApiKeyId: 'key-1',
      })).to.be.rejectedWith('Delegated session is no longer active');
    });

    it('does not perform database checks for ordinary user sessions', async () => {
      await authService.assertDelegatedSessionActive({ userId: 'user123' });

      sinon.assert.notCalled(externalSessionExchangeService.isDelegatedActorActive);
      sinon.assert.notCalled(userService.findByUserId);
    });

    it('accepts only an active scoped Bot Service key with delivery authority', async () => {
      const key: ApiKey = {
        id: 'key-1',
        userId: 'bot-1',
        name: 'bot',
        hashedSecret: 'hash',
        createdAt: new Date(),
        authorizationMode: 'scoped',
        capabilities: ['bot:receive-deliveries'],
      };
      apiKeyAppService.findByRawSecret.resolves(key);
      apiKeyAppService.findById.resolves(key);
      apiKeyAppService.updateLastUsedAt.resolves();
      userService.findByUserId.withArgs('bot-1').resolves({
        id: 'bot-1',
        status: 'active',
        role: 'user',
        type: 'service',
        servicePurpose: 'bot',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      expect(await authService.validateBotDeliveryKey('Bearer sk-gaia-bot', 'discord_bot')).to.deep.equal({
        kind: 'bot_delivery',
        serviceUserId: 'bot-1',
        apiKeyId: 'key-1',
        platform: 'discord_bot',
      });
      sinon.assert.calledOnceWithExactly(apiKeyAppService.updateLastUsedAt, 'key-1');
    });

    it('rejects query-style, full, unrelated, and revoked credentials for bot delivery', async () => {
      await expect(authService.validateBotDeliveryKey(undefined, 'discord_bot'))
        .to.be.rejectedWith('A Bot Service API key is required');

      const key: ApiKey = {
        id: 'key-1',
        userId: 'bot-1',
        name: 'bot',
        hashedSecret: 'hash',
        createdAt: new Date(),
        authorizationMode: 'full',
        capabilities: ['bot:receive-deliveries'],
      };
      apiKeyAppService.findByRawSecret.resolves(key);
      apiKeyAppService.findById.resolves(key);
      userService.findByUserId.withArgs('bot-1').resolves({
        id: 'bot-1',
        status: 'active',
        role: 'user',
        type: 'service',
        servicePurpose: 'bot',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(authService.validateBotDeliveryKey('Bearer sk-gaia-full', 'discord_bot'))
        .to.be.rejectedWith('Bot delivery authority is no longer active');

      apiKeyAppService.findById.resolves({ ...key, authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'] });

      await expect(authService.validateBotDeliveryKey('Bearer sk-gaia-unrelated', 'discord_bot'))
        .to.be.rejectedWith('Bot delivery authority is no longer active');

      apiKeyAppService.findById.resolves({ ...key, authorizationMode: 'scoped', revokedAt: new Date() });

      await expect(authService.validateBotDeliveryKey('Bearer sk-gaia-revoked', 'discord_bot'))
        .to.be.rejectedWith('Bot delivery authority is no longer active');
    });
  });
});
