import { expect } from "chai";
import sinon from "sinon";
import { OAuthTempStateAppService } from "../oauth/OAuthTempStateAppService.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { IntegrationAppServiceImpl } from "../integrations/IntegrationAppServiceImpl.js";
import { ConfigService } from "@gaia-framework/config";
import { IntegrationAuthType } from "../../../../../shared/domain/models/OAuthToken.js";
import { TwitterIntegrationAppService } from "./TwitterIntegrationAppService.js";

function fakeTempState(overrides: Partial<any> = {}) {
  return {
    state: "state",
    userId: "u",
    challenge: "challenge",
    codeVerifier: "verifier",
    redirectUri: "http://localhost:3000/allowed",
    expiresAt: Date.now() + 10000,
    ip: "127.0.0.1",
    userAgent: "agent",
    txnId: "t",
    createdAt: new Date(),
    type: "oauth" as IntegrationAuthType,
    ...overrides
  };
}

describe("TwitterIntegrationAppService", () => {
  let service: TwitterIntegrationAppService;
  let tempStateStore: sinon.SinonStubbedInstance<OAuthTempStateAppService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let integrationAppService: sinon.SinonStubbedInstance<IntegrationAppServiceImpl>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;

  let fakeOAuth2: any;
  let fakeClient: any;

  beforeEach(() => {
    tempStateStore = sinon.createStubInstance(OAuthTempStateAppService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    integrationAppService = sinon.createStubInstance(IntegrationAppServiceImpl);
    configService = sinon.createStubInstance(ConfigService);

    fakeOAuth2 = { exchangeCode: sinon.stub() };
    fakeClient = { users: { getMe: sinon.stub() } };

    service = new TwitterIntegrationAppService(
      tempStateStore,
      loggerService,
      integrationAppService,
      configService,
      (_: any) => fakeClient,
      (_: any) => fakeOAuth2
    );
  });

  describe("handleOAuthCallback", () => {
    it("should return error if temp state is missing", async () => {
      tempStateStore.consumeTempState.resolves(null);
      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result).to.have.property("error", "Invalid or expired state.");
      expect(result).to.have.property("status", 400);
    });

    it("should return error if user info is missing id or username", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      configService.getStringArray.returns(["scope1"]);

      const fakeTokens = {
        access_token: "tok",
        refresh_token: "ref",
        expires_in: 3600,
        scope: "tweet.read"
      };

      fakeOAuth2.exchangeCode.resolves(fakeTokens);
      fakeClient.users.getMe.resolves({ data: { id: undefined, username: undefined } });

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result).to.have.property("error", "Failed to retrieve Twitter user identifier or username.");
      expect(result).to.have.property("status", 500);
      expect(result).to.have.property("userId", "u");
    });

    it("should correctly split multiple scopes into an array", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      configService.getStringArray.returns(["tweet.read", "tweet.write"]);

      const fakeTokens = {
        access_token: "tok",
        refresh_token: "ref",
        expires_in: 3600,
        scope: "tweet.read tweet.write"
      };

      fakeOAuth2.exchangeCode.resolves(fakeTokens);
      fakeClient.users.getMe.resolves({ data: { id: "tid", username: "bob" } });

      integrationAppService.connectIntegration.resolves();
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result.scopes).to.deep.equal(["tweet.read", "tweet.write"]);
      sinon.assert.calledWith(
        integrationAppService.connectIntegration,
        "u",
        "x",
        "tid",
        "bob",
        sinon.match({
          accessToken: "tok",
          refreshToken: "ref",
          expiresAt: sinon.match.date,
          scopes: ["tweet.read", "tweet.write"]
        }),
        "state"
      );
    });

    it("should connect integration and delete temp state", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      configService.getStringArray.returns(["tweet.read"]);

      const fakeTokens = {
        access_token: "tok",
        refresh_token: "ref",
        expires_in: 3600,
        scope: "tweet.read"
      };

      fakeOAuth2.exchangeCode.resolves(fakeTokens);
      fakeClient.users.getMe.resolves({ data: { id: "tid", username: "bob" } });

      integrationAppService.connectIntegration.resolves();
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result.userId).to.equal("u");
      expect(result.providerAccountId).to.equal("tid");
      expect(result.providerAccountUsername).to.equal("bob");
      expect(result.scopes).to.deep.equal(["tweet.read"]);
      expect(result.postConnectRedirectUri).to.equal("http://localhost:3000/allowed");
      sinon.assert.calledWith(
        integrationAppService.connectIntegration,
        "u",
        "x",
        "tid",
        "bob",
        sinon.match({
          accessToken: "tok",
          refreshToken: "ref",
          expiresAt: sinon.match.date,
          scopes: ["tweet.read"]
        }),
        "state"
      );
      sinon.assert.calledWith(tempStateStore.deleteTempState, "t");
    });

    it("should return error and log if exception thrown", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      configService.getStringArray.returns(["tweet.read"]);

      fakeOAuth2.exchangeCode.rejects(new Error("fail"));
      loggerService.error.returns();

      // Fake users.getMe (won't be called, but required for constructor)
      fakeClient.users.getMe.resolves({});

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result).to.have.property("error", "fail");
      expect(result).to.have.property("status", 500);
      expect(result).to.have.property("userId", "u");
      sinon.assert.called(loggerService.error);
    });
  });
});
