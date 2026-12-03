import { expect } from "chai";
import sinon from "sinon";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { IntegrationAppService } from "../integrations/IntegrationAppService.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { ConfigService } from "@gaia-framework/config";
import { SpotifyToolService } from "../../../../../core/infrastructure/ai/tools/implementations/spotify/SpoitifyToolService.js";
import { SpotifyIntegrationAppService } from "./SpotifyIntegrationAppService.js";
import { IntegrationAuthType } from "../../../../../shared/domain/models/OAuthToken.js";
import { OAuthTempStateAppService } from "../oauth/OAuthTempStateAppService.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { IntegrationAppServiceImpl } from "../integrations/IntegrationAppServiceImpl.js";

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
describe("SpotifyIntegrationAppService", () => {
  let service: SpotifyIntegrationAppService;
  let tempStateStore: sinon.SinonStubbedInstance<OAuthTempStateStore>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let integrationAppService: sinon.SinonStubbedInstance<IntegrationAppService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let spotifyToolService: sinon.SinonStubbedInstance<SpotifyToolService>;

  beforeEach(() => {
    tempStateStore = sinon.createStubInstance<OAuthTempStateStore>(OAuthTempStateAppService);
    loggerService = sinon.createStubInstance<LoggerService>(WinstonLoggerService);
    integrationAppService = sinon.createStubInstance<IntegrationAppService>(IntegrationAppServiceImpl);
    configService = sinon.createStubInstance<ConfigService>(ConfigService);
    spotifyToolService = sinon.createStubInstance<SpotifyToolService>(SpotifyToolService);

    service = new SpotifyIntegrationAppService(
      tempStateStore,
      loggerService,
      integrationAppService,
      configService,
      spotifyToolService
    );
  });

  describe("handleOAuthCallback", () => {
    it("should throw if code or state is not a string", async () => {
      await expect(service.handleOAuthCallback(undefined as any, "state", "ip")).to.be.rejectedWith(AppError);
      await expect(service.handleOAuthCallback("code", undefined as any, "ip")).to.be.rejectedWith(AppError);
    });

    it("should throw if temp state is missing", async () => {
      tempStateStore.consumeTempState.resolves(null);
      await expect(service.handleOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });

    it("should throw if no access token returned", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("http://localhost:3000/allowed");
      spotifyToolService.exchangeCodeForToken.resolves({});
      await expect(service.handleOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });

    it("should throw if user info is missing id or username", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("http://localhost:3000/allowed");
      spotifyToolService.exchangeCodeForToken.resolves({ access_token: "tok", scope: "user-read-private" });
      spotifyToolService.fetchUserInfo.resolves({ id: undefined, display_name: undefined });
      await expect(service.handleOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });

    it("should connect integration and delete temp state", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("http://localhost:3000/allowed");
      spotifyToolService.exchangeCodeForToken.resolves({
        access_token: "tok",
        refresh_token: "ref",
        scope: "user-read-private",
        expires_in: 3600
      });
      spotifyToolService.fetchUserInfo.resolves({ id: "spid", display_name: "bob" });
      integrationAppService.connectIntegration.resolves();
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result.userId).to.equal("u");
      expect(result.providerAccountId).to.equal("spid");
      expect(result.providerAccountUsername).to.equal("bob");
      expect(result.scopes).to.deep.equal(["user-read-private"]);
      expect(result.postConnectRedirectUri).to.equal("http://localhost:3000/allowed");
      sinon.assert.calledWith(
        integrationAppService.connectIntegration,
        "u",
        "spotify",
        "spid",
        "bob",
        sinon.match({
          accessToken: "tok",
          refreshToken: "ref",
          expiresAt: sinon.match.date,
          scopes: ["user-read-private"]
        }),
        "state"
      );
      sinon.assert.calledWith(tempStateStore.deleteTempState, "t");
    });

    it("should connect integration and delete temp state with fallback username", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("http://localhost:3000/allowed");
      spotifyToolService.exchangeCodeForToken.resolves({
        access_token: "tok",
        refresh_token: "ref",
        scope: "user-read-private",
        expires_in: 3600
      });
      spotifyToolService.fetchUserInfo.resolves({ id: "spid", display_name: undefined });
      integrationAppService.connectIntegration.resolves();
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result.providerAccountUsername).to.equal("spid");
    });

    it("should throw and log error if any error occurs", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("http://localhost:3000/allowed");
      spotifyToolService.exchangeCodeForToken.rejects(new Error("fail"));
      loggerService.error.returns();
      await expect(service.handleOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
      sinon.assert.called(loggerService.error);
    });
  });
});
