import express from "express";
import request from "supertest";
import type { Knex } from "knex";
import { KnexOAuthTokenDao } from "../persistence/dao/knex/KnexOAuthTokenDao.js";
import { OAuthTokenRepositoryImpl } from "../persistence/repositories/OAuthTokenRepositoryImpl.js";
import { OAuthTokenAppService } from "../../application/services/oauth/OAuthTokenAppService.js";
import { EmailServiceImpl } from "../../../../core/infrastructure/services/email/EmailServiceImpl.js";
import { UserServiceImpl } from "../../../user/domain/services/UserServiceImpl.js";
import { NotificationAppServiceImpl } from "../../../notifications/application/services/notifications/NotificationAppServiceImpl.js";
import { expect } from "chai";
import sinon from "sinon";
import nodeMocksHttp, { MockRequest, MockResponse } from "node-mocks-http";
import { IntegrationsController } from "./IntegrationsController.js";
import { IntegrationAppService } from "../../application/services/integrations/IntegrationAppService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { TwitterIntegrationAppService } from "../../application/services/providers/TwitterIntegrationAppService.js";
import { GithubIntegrationAppService } from "../../application/services/providers/GithubIntegrationAppService.js";
import { SpotifyIntegrationAppService } from "../../application/services/providers/SpotifyIntegrationAppService.js";
import { OAuthFlowAppService } from "../../application/services/oauth/OAuthFlowAppService.js";
import { OAuthTempStateStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { IntegrationAppServiceImpl } from "../../application/services/integrations/IntegrationAppServiceImpl.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { OAuthTempStateAppService } from "../../application/services/oauth/OAuthTempStateAppService.js";
import { GoogleIntegrationAppService } from '../../application/services/google/GoogleIntegrationAppService.js';

describe("IntegrationsController", () => {
  let sandbox: sinon.SinonSandbox;
  let integrationAppServiceStub: sinon.SinonStubbedInstance<IntegrationAppService>;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;
  let twitterIntegrationAppServiceStub: sinon.SinonStubbedInstance<TwitterIntegrationAppService>;
  let githubIntegrationAppServiceStub: sinon.SinonStubbedInstance<GithubIntegrationAppService>;
  let spotifyIntegrationAppServiceStub: sinon.SinonStubbedInstance<SpotifyIntegrationAppService>;
  let oauthFlowAppServiceStub: sinon.SinonStubbedInstance<OAuthFlowAppService>;
  let tempStateStoreStub: sinon.SinonStubbedInstance<OAuthTempStateStore>;
  let controller: IntegrationsController;
  let req: MockRequest<any> & Partial<AuthenticatedRequest>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    integrationAppServiceStub = sandbox.createStubInstance(IntegrationAppServiceImpl);
    loggerServiceStub = sandbox.createStubInstance(WinstonLoggerService);
    configServiceStub = sandbox.createStubInstance(ConfigService);
    configServiceStub.getOptionalBoolean.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key.startsWith("integrations.") && key.endsWith(".enabled");
    }
    );
    twitterIntegrationAppServiceStub = sandbox.createStubInstance(TwitterIntegrationAppService);
    githubIntegrationAppServiceStub = sandbox.createStubInstance(GithubIntegrationAppService);
    spotifyIntegrationAppServiceStub = sandbox.createStubInstance(SpotifyIntegrationAppService);
    oauthFlowAppServiceStub = sandbox.createStubInstance(OAuthFlowAppService);
    tempStateStoreStub = sandbox.createStubInstance(OAuthTempStateAppService);

    controller = new IntegrationsController(
      tempStateStoreStub,
      loggerServiceStub,
      integrationAppServiceStub,
      configServiceStub,
      twitterIntegrationAppServiceStub,
      githubIntegrationAppServiceStub,
      spotifyIntegrationAppServiceStub,
      oauthFlowAppServiceStub
    );

    req = nodeMocksHttp.createRequest() as MockRequest<any> & Partial<AuthenticatedRequest>;
    res = nodeMocksHttp.createResponse();

    sinon.stub(res, "status").callsFake(function(code) {
      res.statusCode = code;

      return res;
    });
    sinon.stub(res, "json").callsFake(function(payload) {
      res._getJSON = payload;

      return res;
    });
    sinon.stub(res, "redirect").callsFake(function(url) {
      res._getRedirect = url;

      return res;
    });
    sinon.stub(res, "send").callsFake(function(payload) {
      res._getSend = payload;

      return res;
    });
    sinon.stub(res, "setHeader").callsFake(() => res);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('retains canonical Google account rows for disconnect when provider discovery is disabled', async () => {
    req.userId = 'owner';
    configServiceStub.getOptionalBoolean.returns(false);
    integrationAppServiceStub.listConnectedIntegrations.resolves({
      integrations: [
        {
          provider: 'google', providerAccountId: 'account', providerAccountUsername: 'person@example.com',
          authType: 'oauth', createdAt: new Date(), metadata: { private: 'SENTINEL' },
        },
        {
          provider: 'github',
          providerAccountId: 'github-account',
          providerAccountUsername: 'person',
          authType: 'oauth',
          createdAt: new Date()
        }
      ]
    });
    const google = sandbox.createStubInstance(GoogleIntegrationAppService);
    google.listAccounts.resolves({
      accounts: [{
        provider: 'google', providerAccountId: 'account', providerAccountUsername: 'person@example.com',
        enabledCapabilities: [], grantedCapabilities: ['gmail.read'], missingCapabilities: [],
        reconnectRequired: true, revocationPending: true, status: 'reconnect_required', isDefaultFor: [],
      }], defaults: {}
    });
    Reflect.set(controller, 'googleIntegrationAppService', google);

    await controller.listConnectedIntegrations(req as AuthenticatedRequest, res);

    expect(res._getJSON.integrations).to.have.length(1);
    expect(res._getJSON.integrations[0]).to.include({ provider: 'google', providerAccountId: 'account', revocationPending: true });
    expect(JSON.stringify(res._getJSON)).not.to.include('SENTINEL');
    sinon.assert.calledWithExactly(google.listAccounts, 'owner');
  });

  // --- OAuth Callback Handlers ---

  describe("connected return handling", () => {
    it("preserves the existing web return URI exactly", () => {
      configServiceStub.getOptionalStringArray
        .withArgs("auth.clients.mobile.android.redirectUris")
        .returns(["https://app.example.test/oauth/native/android/callback"]);

      (controller as any).handleConnectedResponse(
        res,
        "https://app.example.test/settings/integrations?linked=github",
        "github",
      );

      expect(res._getRedirect).to.equal(
        "https://app.example.test/settings/integrations?linked=github",
      );
    });

    it("adds a bounded success result only to the exact Android return URI", () => {
      configServiceStub.getOptionalStringArray
        .withArgs("auth.clients.mobile.android.redirectUris")
        .returns(["https://app.example.test/oauth/native/android/callback"]);

      (controller as any).handleConnectedResponse(
        res,
        "https://app.example.test/integrations/native/android/callback",
        "github",
      );

      expect(res._getRedirect).to.equal(
        "https://app.example.test/integrations/native/android/callback" +
        "?integrationProvider=github&integrationStatus=success",
      );
    });
  });

  describe("handleTwitterOAuthCallback", () => {
    it("should return 400 for invalid code/state", async () => {
      req.query = { code: undefined, state: undefined };

      await controller.handleTwitterOAuthCallback(req, res);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Invalid code or state/);
    });

    it("should handle error from service", async () => {
      req.query = { code: "c", state: "s" };
      twitterIntegrationAppServiceStub.handleOAuthCallback.rejects(new Error("fail"));

      await controller.handleTwitterOAuthCallback(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/fail/);
    });

    it("should handle error result from service", async () => {
      req.query = { code: "c", state: "s" };
      twitterIntegrationAppServiceStub.handleOAuthCallback.resolves({ error: "bad", status: 401 });

      await controller.handleTwitterOAuthCallback(req, res);

      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.match(/bad/);
    });

    it("should call handleConnectedResponse on success", async () => {
      req.query = { code: "c", state: "s" };
      twitterIntegrationAppServiceStub.handleOAuthCallback.resolves({
        userId: "u1",
        providerAccountId: "aid",
        providerAccountUsername: "auser",
        scopes: ["a"],
        postConnectRedirectUri: "https://redirect"
      });
      const spy = sandbox.spy(controller as any, "handleConnectedResponse");

      await controller.handleTwitterOAuthCallback(req, res);

      expect(spy.calledOnce).to.equal(true);
    });
  });

  describe("handleGithubOAuthCallback", () => {
    it("should return 400 for invalid code/state", async () => {
      req.query = { code: undefined, state: undefined };

      await controller.handleGithubOAuthCallback(req, res);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Invalid code or state/);
    });

    it("should handle AppError from service", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleOAuthCallback.rejects(new AppError(403, "forbidden"));

      await controller.handleGithubOAuthCallback(req, res);

      expect(res.statusCode).to.equal(403);
      expect(res._getJSON.error).to.match(/forbidden/);
    });

    it("should handle error from service", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleOAuthCallback.rejects(new Error("fail"));

      await controller.handleGithubOAuthCallback(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/fail/);
    });

    it("should call handleConnectedResponse on success", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleOAuthCallback.resolves({
        userId: "u1",
        providerAccountId: "aid",
        providerAccountUsername: "auser",
        scopes: ["a"],
        postConnectRedirectUri: "https://redirect"
      });
      const spy = sandbox.spy(controller as any, "handleConnectedResponse");

      await controller.handleGithubOAuthCallback(req, res);

      expect(spy.calledOnce).to.equal(true);
    });
  });

  describe("handleSpotifyOAuthCallback", () => {
    it("should call handleConnectedResponse on success", async () => {
      req.query = { code: "c", state: "s" };
      spotifyIntegrationAppServiceStub.handleOAuthCallback.resolves({
        userId: "u1",
        providerAccountId: "aid",
        providerAccountUsername: "auser",
        scopes: ["a"],
        postConnectRedirectUri: "https://redirect"
      });
      const spy = sandbox.spy(controller as any, "handleConnectedResponse");

      await controller.handleSpotifyOAuthCallback(req, res);

      expect(spy.calledOnce).to.equal(true);
    });

    it("should handle AppError from service", async () => {
      req.query = { code: "c", state: "s" };
      spotifyIntegrationAppServiceStub.handleOAuthCallback.rejects(new AppError(401, "bad"));

      await controller.handleSpotifyOAuthCallback(req, res);

      expect(res.statusCode).to.equal(401);
      expect(res._getJSON.error).to.match(/bad/);
    });

    it("should handle error from service", async () => {
      req.query = { code: "c", state: "s" };
      spotifyIntegrationAppServiceStub.handleOAuthCallback.rejects(new Error("fail"));

      await controller.handleSpotifyOAuthCallback(req, res);

      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/fail/);
    });
  });

  // --- Integration Management ---

  describe("deleteIntegration", () => {
    it("should return 400 if userId missing", async () => {
      req.userId = undefined;
      req.params = { provider: "github" };

      await controller.deleteIntegration(req, res);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.match(/Unauthorized/);
    });

    it("should call service and return success", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      integrationAppServiceStub.deleteIntegration.resolves();

      await controller.deleteIntegration(req, res);

      expect(res._getJSON.success).to.equal(true);
    });

    it("should return 404 if no integration found", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      integrationAppServiceStub.deleteIntegration.rejects(new Error("No integration found"));

      await controller.deleteIntegration(req, res);

      expect(res.statusCode).to.equal(404);
    });

    it("should return 500 for other errors", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      integrationAppServiceStub.deleteIntegration.rejects(new Error("fail"));

      await controller.deleteIntegration(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  for (const provider of ["github", "google"]) {
    for (const rawPrimary of [0, 1, false, true]) {
      it(`serializes ${provider} connected primary flag ${JSON.stringify(rawPrimary)} as an HTTP boolean`, async () => {
        const row = {
          id: "credential",
          userId: "u1",
          provider,
          providerAccountId: "account",
          providerAccountUsername: "synthetic@example.test",
          authType: "oauth",
          isPrimary: rawPrimary,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const query = {
          where: sandbox.stub().resolves([row]),
        };
        const knex = sandbox.stub().withArgs("oauth_tokens").returns(query) as unknown as Knex;
        configServiceStub.getString.withArgs("integrations.oauthTokenEncryptionKey").returns("a".repeat(64));

        const dao = new KnexOAuthTokenDao(
          configServiceStub,
          knex,
        );
        const repository = new OAuthTokenRepositoryImpl(dao);
        const tokens = new OAuthTokenAppService(repository);
        const service = new IntegrationAppServiceImpl(
          tokens,
          tempStateStoreStub,
          sandbox.createStubInstance(EmailServiceImpl),
          sandbox.createStubInstance(UserServiceImpl),
          sandbox.createStubInstance(NotificationAppServiceImpl),
          loggerServiceStub,
        );
        const google = sandbox.createStubInstance(GoogleIntegrationAppService);
        google.listAccounts.resolves({
          accounts: [{
            provider: "google",
            providerAccountId: "account",
            providerAccountUsername: "synthetic@example.test",
            enabledCapabilities: ["gmail.read"],
            grantedCapabilities: ["gmail.read"],
            missingCapabilities: [],
            reconnectRequired: false,
            revocationPending: false,
            status: "connected",
            isDefaultFor: [],
          }],
          defaults: {},
        });

        const actualController = new IntegrationsController(
          tempStateStoreStub,
          loggerServiceStub,
          service,
          configServiceStub,
          twitterIntegrationAppServiceStub,
          githubIntegrationAppServiceStub,
          spotifyIntegrationAppServiceStub,
          oauthFlowAppServiceStub,
          google,
        );
        const app = express();
        app.get("/api/v1/integrations/connected", (request, response) => {
          (request as AuthenticatedRequest).userId = "u1";

          return actualController.listConnectedIntegrations(request as AuthenticatedRequest, response);
        });

        const response = await request(app).get("/api/v1/integrations/connected").expect(200);

        expect(response.body.integrations).to.have.length(1);
        expect(response.body.integrations[0].isPrimary).to.equal(rawPrimary === true || rawPrimary === 1);
        expect(typeof response.body.integrations[0].isPrimary).to.equal("boolean");
        expect(response.body.integrations[0]).not.to.have.property("accessToken");
        expect(response.body.integrations[0]).not.to.have.property("refreshToken");
        sinon.assert.calledOnceWithExactly(query.where, { userId: "u1" });
      });
    }
  }

  describe("listConnectedIntegrations", () => {
    it("should return 400 if userId missing", async () => {
      req.userId = undefined;

      await controller.listConnectedIntegrations(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should call service and return integrations with only allowed props", async () => {
      req.userId = "u1";
      const now = new Date();
      integrationAppServiceStub.listConnectedIntegrations.resolves({
        integrations: [{
          provider: "github",
          providerAccountId: "aid",
          providerAccountUsername: "auser",
          createdAt: now,
          scopes: ["repo"],
          isPrimary: true,
          authType: "oauth",
          metadata: { foo: "bar" }
        }]
      });

      await controller.listConnectedIntegrations(req, res);

      expect(res._getJSON.integrations).to.be.an("array");
      const integ = res._getJSON.integrations[0];

      expect(integ).to.have.property("provider", "github");
      expect(integ).to.have.property("providerAccountId", "aid");
      expect(integ).to.have.property("providerAccountUsername", "auser");
      expect(new Date(integ.createdAt).toISOString()).to.equal(now.toISOString());
      expect(integ).to.have.property("scopes").that.deep.equals(["repo"]);
      expect(integ).to.have.property("isPrimary", true);
      expect(integ).to.have.property("authType", "oauth");
      expect(integ).to.have.property("metadata").that.deep.equals({ foo: "bar" });
      // Ensure sensitive fields are NOT present
      expect(integ).to.not.have.property("accessToken");
      expect(integ).to.not.have.property("refreshToken");
      expect(integ).to.not.have.property("expiresAt");
      expect(integ).to.not.have.property("id");
      expect(integ).to.not.have.property("userId");
      expect(integ).to.not.have.property("updatedAt");
    });

    it("should call service and return empty array if no integrations", async () => {
      req.userId = "u1";
      integrationAppServiceStub.listConnectedIntegrations.resolves({ integrations: [] });

      await controller.listConnectedIntegrations(req, res);

      expect(res._getJSON.integrations).to.be.an("array").with.length(0);
    });

    it("should call service and return multiple integrations", async () => {
      req.userId = "u1";
      const now = new Date();
      integrationAppServiceStub.listConnectedIntegrations.resolves({
        integrations: [
          {
            provider: "github",
            providerAccountId: "aid",
            providerAccountUsername: "auser",
            createdAt: now,
            scopes: ["repo"],
            isPrimary: true,
            authType: "oauth",
            metadata: { foo: "bar" }
          },
          {
            provider: "github",
            providerAccountId: "aid2",
            providerAccountUsername: "auser2",
            createdAt: now,
            scopes: ["repo", "gist"],
            isPrimary: false,
            authType: "app_installation",
            metadata: {}
          }
        ]
      });

      await controller.listConnectedIntegrations(req, res);

      expect(res._getJSON.integrations).to.be.an("array").with.lengthOf(2);
      const integ1 = res._getJSON.integrations[0];
      const integ2 = res._getJSON.integrations[1];

      expect(integ1).to.deep.include({
        provider: "github",
        providerAccountId: "aid",
        providerAccountUsername: "auser",
        scopes: ["repo"],
        isPrimary: true,
        authType: "oauth",
        metadata: { foo: "bar" }
      });
      expect(integ2).to.deep.include({
        provider: "github",
        providerAccountId: "aid2",
        providerAccountUsername: "auser2",
        scopes: ["repo", "gist"],
        isPrimary: false,
        authType: "app_installation",
        metadata: {}
      });
      // Ensure sensitive/internal fields are NOT present
      [integ1, integ2].forEach(integ => {
        expect(integ).to.not.have.property("id");
        expect(integ).to.not.have.property("userId");
        expect(integ).to.not.have.property("accessToken");
        expect(integ).to.not.have.property("refreshToken");
        expect(integ).to.not.have.property("expiresAt");
        expect(integ).to.not.have.property("updatedAt");
      });
    });

    it("should return 500 on error", async () => {
      req.userId = "u1";
      integrationAppServiceStub.listConnectedIntegrations.rejects(new Error("fail"));

      await controller.listConnectedIntegrations(req, res);

      expect(res.statusCode).to.equal(500);
    });

    it("should hide stored credentials for disabled integrations", async () => {
      req.userId = "u1";
      configServiceStub.getOptionalBoolean.returns(false);
      integrationAppServiceStub.listConnectedIntegrations.resolves({
        integrations: [{
          provider: "github",
          providerAccountId: "installation-1",
          providerAccountUsername: "octocat",
          createdAt: new Date(),
          scopes: ["repo"],
          isPrimary: true,
          authType: "app_installation",
          metadata: {},
        }],
      });

      await controller.listConnectedIntegrations(req, res);

      expect(res._getJSON.integrations).to.deep.equal([]);
    });
  });

  describe("listAvailableIntegrations", () => {
    it("should return 401 if userId missing", async () => {
      req.userId = undefined;

      await controller.listAvailableIntegrations(req, res);

      expect(res.statusCode).to.equal(401);
    });

    it("should call service and return integrations", async () => {
      req.userId = "u1";
      oauthFlowAppServiceStub.listAvailableIntegrations.resolves({ integrations: [{ provider: "github" }] });

      await controller.listAvailableIntegrations(req, res);

      expect(res._getJSON.integrations).to.be.an("array");
    });

    it("should return 500 on error", async () => {
      req.userId = "u1";
      oauthFlowAppServiceStub.listAvailableIntegrations.rejects(new Error("fail"));

      await controller.listAvailableIntegrations(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("startOAuth", () => {
    it("should return 401 if userId missing", async () => {
      req.userId = undefined;
      req.query = { redirectUri: "https://r" };

      await controller.startOAuth(req, res);

      expect(res.statusCode).to.equal(401);
    });

    it("should return 400 if redirectUri missing", async () => {
      req.userId = "u1";
      req.query = {};

      await controller.startOAuth(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should redirect to oauthUrl on success", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      req.params = { provider: "github" };
      oauthFlowAppServiceStub.startOAuthFlow.resolves({ oauthUrl: "https://oauth" });

      await controller.startOAuth(req, res);

      expect(res._getRedirect).to.equal("https://oauth");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      req.params = { provider: "github" };
      oauthFlowAppServiceStub.startOAuthFlow.rejects(new AppError(400, "bad"));

      await controller.startOAuth(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      req.params = { provider: "github" };
      oauthFlowAppServiceStub.startOAuthFlow.rejects(new Error("fail"));

      await controller.startOAuth(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("startIntegrationFlow", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.body = {};

      await controller.startIntegrationFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 400 if invalid redirectUri", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "bad" };
      configServiceStub.getStringArray.returns(["https://allowed.com"]);
      // isAllowedRedirectUri is imported, so can't stub easily, but you can test the error path
      await controller.startIntegrationFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return txnId on success", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      configServiceStub.getStringArray.returns(["https://allowed.com"]);
      oauthFlowAppServiceStub.startIntegrationFlow.resolves({ txnId: "tid" });

      await controller.startIntegrationFlow(req, res);

      expect(res._getJSON.txnId).to.equal("tid");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      configServiceStub.getStringArray.returns(["https://allowed.com"]);
      oauthFlowAppServiceStub.startIntegrationFlow.rejects(new AppError(400, "bad"));

      await controller.startIntegrationFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      configServiceStub.getStringArray.returns(["https://allowed.com"]);
      oauthFlowAppServiceStub.startIntegrationFlow.rejects(new Error("fail"));

      await controller.startIntegrationFlow(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("getProviderOAuthUrl", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.params = {};
      req.query = {};

      await controller.getProviderOAuthUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return oauthUrl on success", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      oauthFlowAppServiceStub.getProviderOAuthUrl.resolves({ oauthUrl: "https://oauth" });

      await controller.getProviderOAuthUrl(req, res);

      expect(res._getJSON.oauthUrl).to.equal("https://oauth");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      oauthFlowAppServiceStub.getProviderOAuthUrl.rejects(new AppError(400, "bad"));

      await controller.getProviderOAuthUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      oauthFlowAppServiceStub.getProviderOAuthUrl.rejects(new Error("fail"));

      await controller.getProviderOAuthUrl(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("setPrimaryIntegration", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.params = {};

      await controller.setPrimaryIntegration(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should call service and return 200", async () => {
      req.userId = "u1";
      req.params = { provider: "github", accountId: "aid" };
      integrationAppServiceStub.setPrimaryIntegration.resolves();

      await controller.setPrimaryIntegration(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON.message).to.match(/Primary integration set/);
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.params = { provider: "github", accountId: "aid" };
      integrationAppServiceStub.setPrimaryIntegration.rejects(new AppError(404, "not found"));

      await controller.setPrimaryIntegration(req, res);

      expect(res.statusCode).to.equal(404);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.params = { provider: "github", accountId: "aid" };
      integrationAppServiceStub.setPrimaryIntegration.rejects(new Error("fail"));

      await controller.setPrimaryIntegration(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  // --- GitHub App Installation and OAuth Flows ---

  describe("handleAppInstallation", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.params = {};
      req.query = {};

      await controller.handleAppInstallation(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 400 if missing redirectUri", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = {};

      await controller.handleAppInstallation(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should redirect to installUrl for github", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppInstallation.resolves({ installUrl: "https://install" });

      await controller.handleAppInstallation(req, res);

      expect(res._getRedirect).to.equal("https://install");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppInstallation.rejects(new AppError(400, "bad"));

      await controller.handleAppInstallation(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppInstallation.rejects(new Error("fail"));

      await controller.handleAppInstallation(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("handleGithubAppSetupCallback", () => {
    it("redirects to GitHub user authorization when setup returns a continuation", async () => {
      req.query = { state: "s", installation_id: "42" };
      githubIntegrationAppServiceStub.handleAppSetupCallback.resolves({
        redirectUrl: "https://github.com/login/oauth/authorize?state=opaque",
      });

      await controller.handleGithubAppSetupCallback(req, res);

      expect(res._getRedirect).to.equal("https://github.com/login/oauth/authorize?state=opaque");
    });

    it("should call handleConnectedResponse if postConnectRedirectUri", async () => {
      req.query = { state: "s", installation_id: "iid" };
      githubIntegrationAppServiceStub.handleAppSetupCallback.resolves({ postConnectRedirectUri: "https://r" });
      const spy = sandbox.spy(controller as any, "handleConnectedResponse");

      await controller.handleGithubAppSetupCallback(req, res);

      expect(spy.calledOnce).to.equal(true);
    });

    it("should send HTML if no postConnectRedirectUri", async () => {
      req.query = { state: "s", installation_id: "iid" };
      githubIntegrationAppServiceStub.handleAppSetupCallback.resolves({ postConnectRedirectUri: undefined });

      await controller.handleGithubAppSetupCallback(req, res);

      expect(res._getSend).to.match(/GitHub App installed/);
    });

    it("should return error from AppError", async () => {
      req.query = { state: "s", installation_id: "iid" };
      githubIntegrationAppServiceStub.handleAppSetupCallback.rejects(new AppError(400, "bad"));

      await controller.handleGithubAppSetupCallback(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.query = { state: "s", installation_id: "iid" };
      githubIntegrationAppServiceStub.handleAppSetupCallback.rejects(new Error("fail"));

      await controller.handleGithubAppSetupCallback(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("startAppInstallFlow", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.body = {};

      await controller.startAppInstallFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return txnId on success", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppInstallFlow.resolves({ txnId: "tid" });

      await controller.startAppInstallFlow(req, res);

      expect(res._getJSON.txnId).to.equal("tid");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppInstallFlow.rejects(new AppError(400, "bad"));

      await controller.startAppInstallFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppInstallFlow.rejects(new Error("fail"));

      await controller.startAppInstallFlow(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("getAppInstallUrl", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.params = {};
      req.query = {};

      await controller.getAppInstallUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return installUrl on success", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppInstallUrl.resolves({ installUrl: "https://install" });

      await controller.getAppInstallUrl(req, res);

      expect(res._getJSON.installUrl).to.equal("https://install");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppInstallUrl.rejects(new AppError(400, "bad"));

      await controller.getAppInstallUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.params = { provider: "github" };
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppInstallUrl.rejects(new Error("fail"));

      await controller.getAppInstallUrl(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("handleGithubAppOAuthAuthorize", () => {
    it("should return 401 if userId missing", async () => {
      req.userId = undefined;
      req.query = { redirectUri: "https://r" };

      await controller.handleGithubAppOAuthAuthorize(req, res);

      expect(res.statusCode).to.equal(401);
    });

    it("should redirect to github app oauth url on success", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppOAuthAuthorize.resolves({ redirectUrl: "https://oauth" });

      await controller.handleGithubAppOAuthAuthorize(req, res);

      expect(res._getRedirect).to.equal("https://oauth");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppOAuthAuthorize.rejects(new AppError(400, "bad"));

      await controller.handleGithubAppOAuthAuthorize(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.query = { redirectUri: "https://r" };
      githubIntegrationAppServiceStub.handleAppOAuthAuthorize.rejects(new Error("fail"));

      await controller.handleGithubAppOAuthAuthorize(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("handleGithubAppOAuthCallback", () => {
    it("should call handleConnectedResponse on success", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleAppOAuthCallback.resolves({ redirect: "https://r" });
      const spy = sandbox.spy(controller as any, "handleConnectedResponse");

      await controller.handleGithubAppOAuthCallback(req, res);

      expect(spy.calledOnce).to.equal(true);
    });

    it("should return error from AppError", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleAppOAuthCallback.rejects(new AppError(400, "bad"));

      await controller.handleGithubAppOAuthCallback(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.query = { code: "c", state: "s" };
      githubIntegrationAppServiceStub.handleAppOAuthCallback.rejects(new Error("fail"));

      await controller.handleGithubAppOAuthCallback(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("startGithubAppOAuthFlow", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.body = {};

      await controller.startGithubAppOAuthFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return txnId on success", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppOAuthFlow.resolves({ txnId: "tid" });

      await controller.startGithubAppOAuthFlow(req, res);

      expect(res._getJSON.txnId).to.equal("tid");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppOAuthFlow.rejects(new AppError(400, "bad"));

      await controller.startGithubAppOAuthFlow(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.body = { challenge: "c", redirectUri: "https://allowed.com" };
      githubIntegrationAppServiceStub.startAppOAuthFlow.rejects(new Error("fail"));

      await controller.startGithubAppOAuthFlow(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("getGithubAppOAuthUrl", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.query = {};

      await controller.getGithubAppOAuthUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return oauthUrl on success", async () => {
      req.userId = "u1";
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppOAuthUrl.resolves({ oauthUrl: "https://oauth" });

      await controller.getGithubAppOAuthUrl(req, res);

      expect(res._getJSON.oauthUrl).to.equal("https://oauth");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppOAuthUrl.rejects(new AppError(400, "bad"));

      await controller.getGithubAppOAuthUrl(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.query = { txnId: "tid" };
      githubIntegrationAppServiceStub.getAppOAuthUrl.rejects(new Error("fail"));

      await controller.getGithubAppOAuthUrl(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("linkGithubAppInstallation", () => {
    it("should return 400 if missing params", async () => {
      req.userId = undefined;
      req.body = {};

      await controller.linkGithubAppInstallation(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return result on success", async () => {
      req.userId = "u1";
      req.body = { installationId: "iid", accountLogin: "alogin", accountType: "User" };
      githubIntegrationAppServiceStub.linkAppInstallation.resolves({ success: true });

      await controller.linkGithubAppInstallation(req, res);

      expect(res._getJSON.success).to.equal(true);
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      req.body = { installationId: "iid", accountLogin: "alogin", accountType: "User" };
      githubIntegrationAppServiceStub.linkAppInstallation.rejects(new AppError(400, "bad"));

      await controller.linkGithubAppInstallation(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      req.body = { installationId: "iid", accountLogin: "alogin", accountType: "User" };
      githubIntegrationAppServiceStub.linkAppInstallation.rejects(new Error("fail"));

      await controller.linkGithubAppInstallation(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });

  describe("listGithubAppRepositories", () => {
    it("returns the signed-in user's repository choices and prevents caching", async () => {
      req.userId = "u1";
      req.params = { installationId: "45" };
      const repositories = [{ id: "99", fullName: "workspace/app" }];
      githubIntegrationAppServiceStub.listAppRepositories.withArgs("u1", "45").resolves(repositories);

      await controller.listGithubAppRepositories(req, res);

      expect(res._getJSON).to.deep.equal({ repositories });
      sinon.assert.calledWith(res.setHeader as sinon.SinonStub, "Cache-Control", "no-store");
    });

    it("rejects invalid installation IDs before requesting a catalog", async () => {
      req.userId = "u1";
      req.params = { installationId: "invalid" };
      await controller.listGithubAppRepositories(req, res);
      expect(res.statusCode).to.equal(400);
      sinon.assert.notCalled(githubIntegrationAppServiceStub.listAppRepositories);
    });
  });

  describe("listGithubAppInstallations", () => {
    it("should return 401 if userId missing", async () => {
      req.userId = undefined;

      await controller.listGithubAppInstallations(req, res);

      expect(res.statusCode).to.equal(401);
    });

    it("should return installations on success", async () => {
      req.userId = "u1";
      githubIntegrationAppServiceStub.listAppInstallations.resolves({ installations: [{ id: 1 }] });

      await controller.listGithubAppInstallations(req, res);

      expect(res._getJSON.installations).to.be.an("array");
    });

    it("should return error from AppError", async () => {
      req.userId = "u1";
      githubIntegrationAppServiceStub.listAppInstallations.rejects(new AppError(400, "bad"));

      await controller.listGithubAppInstallations(req, res);

      expect(res.statusCode).to.equal(400);
    });

    it("should return 500 on other errors", async () => {
      req.userId = "u1";
      githubIntegrationAppServiceStub.listAppInstallations.rejects(new Error("fail"));

      await controller.listGithubAppInstallations(req, res);

      expect(res.statusCode).to.equal(500);
    });
  });
});
