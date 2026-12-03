import assert from 'node:assert/strict';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { IntegrationAppServiceImpl } from "../integrations/IntegrationAppServiceImpl.js";
import { ConfigService } from "@gaia-framework/config";
import { OAuthTempStateAppService } from "../oauth/OAuthTempStateAppService.js";
import { OAuthTokenAppService } from "../oauth/OAuthTokenAppService.js";
import { GithubService } from "../../../../../core/infrastructure/ai/tools/implementations/github/GithubService.js";
import { IntegrationCredential } from "../../../../../shared/domain/models/OAuthToken.js";
import { OAuthTempState } from "../../../../../shared/domain/models/OAuthTempState.js";
import { WinstonLoggerService } from "../../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { GithubIntegrationAppService } from "./GithubIntegrationAppService.js";
import { NotificationAppService } from "../../../../../shared/application/services/notifications/NotificationAppService.js";
import { OAuthRefreshRejectedError } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { GitHubAppUserAuthorizationService } from "./GitHubAppUserAuthorizationService.js";
import { GithubAppInstallationAppService } from "./GithubAppInstallationAppService.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";

function fakeTempState(overrides: Partial<OAuthTempState> = {}): OAuthTempState {
  return {
    state: "state",
    userId: "u",
    challenge: "challenge",
    codeVerifier: "verifier",
    redirectUri: "/allowed",
    expiresAt: Date.now() + 10000,
    ip: "127.0.0.1",
    userAgent: "agent",
    txnId: "t",
    createdAt: new Date(),
    type: "oauth",
    ...overrides
  };
}

function fakeCredential(overrides: Partial<IntegrationCredential> = {}): IntegrationCredential {
  return {
    id: "id",
    authType: "oauth",
    userId: "u",
    provider: "github",
    providerAccountId: "pid",
    providerAccountUsername: "bob",
    accessToken: "tok",
    refreshToken: "ref",
    expiresAt: new Date(Date.now() + 10000),
    scopes: ["repo"],
    createdAt: new Date(),
    updatedAt: new Date(),
    isPrimary: false,
    metadata: {},
    ...overrides
  };
}

use(chaiAsPromised);

describe("GithubIntegrationAppService", () => {
  let service: GithubIntegrationAppService;
  let tempStateStore: sinon.SinonStubbedInstance<OAuthTempStateAppService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let integrationAppService: sinon.SinonStubbedInstance<IntegrationAppServiceImpl>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let githubService: sinon.SinonStubbedInstance<GithubService>;
  let tokenStore: sinon.SinonStubbedInstance<OAuthTokenAppService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let appUserAuthorization: sinon.SinonStubbedInstance<GitHubAppUserAuthorizationService>;
  let appInstallations: sinon.SinonStubbedInstance<GithubAppInstallationAppService>;

  beforeEach(() => {
    tempStateStore = sinon.createStubInstance(OAuthTempStateAppService);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    integrationAppService = sinon.createStubInstance(IntegrationAppServiceImpl);
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalBoolean.withArgs("integrations.github.enabled").returns(true);
    configService.getOptionalString.callsFake(path => String(path).startsWith('integrations.github.')
      && String(path) !== 'integrations.github.app.privateKeyPath' ? 'configured' : undefined);
    githubService = sinon.createStubInstance(GithubService);
    tokenStore = sinon.createStubInstance(OAuthTokenAppService);
    tokenStore.refreshCredential.callsFake(async (credential, refresh) => {
      const update = await refresh(credential);
      const expiresAt = update.expiresAt === undefined ? credential.expiresAt : update.expiresAt ?? undefined;
      return {
        ...credential, ...update, expiresAt,
        credentialVersion: (credential.credentialVersion ?? 0) + 2,
        refreshLeaseToken: null,
        refreshLeaseExpiresAt: null,
      };
    });
    notificationAppService = {
      createNotification: sinon.stub().resolves({ id: 'notification-1' } as any),
      listNotifications: sinon.stub(),
      getNotification: sinon.stub(),
      updateNotification: sinon.stub(),
      archiveNotification: sinon.stub(),
      deleteNotification: sinon.stub(),
      markNotificationRead: sinon.stub(),
      markNotificationUnread: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    appUserAuthorization = sinon.createStubInstance(GitHubAppUserAuthorizationService);
    appInstallations = sinon.createStubInstance(GithubAppInstallationAppService);

    service = new GithubIntegrationAppService(
      tempStateStore,
      loggerService,
      integrationAppService,
      configService,
      githubService,
      tokenStore,
      notificationAppService,
      appUserAuthorization,
      appInstallations,
    );
    configService.getStringArray.withArgs("frontendAllowedUrls").returns(["/allowed"]);
  });

  describe("handleOAuthCallback", () => {
    it("should connect integration after atomically consuming temp state", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      githubService.exchangeAppOAuthCodeForToken.resolves({ access_token: "tok", refresh_token: "ref", scope: "repo" });
      githubService.fetchUserInfo.resolves({ id: 123, login: "bob" }); // <-- updated
      integrationAppService.connectIntegration.resolves();

      const result = await service.handleOAuthCallback("code", "state", "ip");
      expect(result.userId).to.equal("u");
      expect(result.providerAccountId).to.equal("123");
      expect(result.providerAccountUsername).to.equal("bob");
      expect(result.scopes).to.deep.equal(["repo"]);
      expect(result.postConnectRedirectUri).to.equal("/allowed");
      sinon.assert.calledWith(integrationAppService.connectIntegration, "u", "github", "123", "bob", sinon.match.object, "state");
      sinon.assert.calledWith(tempStateStore.deleteTempState, "t");
    });

    it("should throw if user info is missing id or login", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      githubService.exchangeAppOAuthCodeForToken.resolves({ access_token: "tok", refresh_token: "ref", scope: "repo" });
      githubService.fetchUserInfo.resolves({ id: undefined, login: undefined }); // <-- updated
      await expect(service.handleOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });
  });

  describe("handleAppSetupCallback", () => {
    it("should throw if temp state is missing or expired", async () => {
      tempStateStore.consumeTempState.resolves(null);
      await expect(service.handleAppSetupCallback("state", "iid")).to.be.rejectedWith(AppError);

      tempStateStore.consumeTempState.resolves(fakeTempState({ expiresAt: Date.now() - 1000 }));
      await expect(service.handleAppSetupCallback("state", "iid")).to.be.rejectedWith(AppError);
    });

    it("should connect integration and delete temp state", async () => {
      const appOAuth = fakeCredential({ id: "app-user", authType: "app_oauth", providerAccountId: "github-user" });
      tempStateStore.consumeTempState.resolves(fakeTempState());
      githubService.getInstallationInfo.resolves({
        id: 123,
        account: { id: 123, login: "bob", type: "User" },
        permissions: { contents: "write" },
        repository_selection: "selected",
      });
      appUserAuthorization.requireInstallation.resolves({
        credential: appOAuth,
        installation: {
          id: "42",
          accountLogin: "bob",
          accountType: "User",
          accountId: "123",
          permissions: { contents: "write" },
        },
      });
      tokenStore.getTokens.resolves([]);
      integrationAppService.connectIntegrationIfAbsent.resolves(true);
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleAppSetupCallback("state", "42");
      expect(result.postConnectRedirectUri).to.equal("/allowed");
      sinon.assert.calledWith(integrationAppService.connectIntegrationIfAbsent, "u", "github", "42", "bob", sinon.match.object);
      sinon.assert.calledOnceWithExactly(tempStateStore.consumeTempState, "state");
      sinon.assert.notCalled(tempStateStore.deleteTempState);
    });

    it("continues through GitHub user authorization when installation access is missing", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      githubService.getInstallationInfo.resolves({
        account: { id: 123, login: "bob", type: "User" },
        permissions: { contents: "write" }, repository_selection: "selected",
      });
      appUserAuthorization.requireInstallation.rejects(new GitHubInteractiveCredentialError(
        "authorization_required", "authorization required",
      ));
      configService.getString.withArgs("integrations.github.app.clientId").returns("client-id");
      configService.getString.withArgs("integrations.github.app.oauthRedirectUri").returns("https://api.test/callback");

      const result = await service.handleAppSetupCallback("state", "42");

      expect(result.redirectUrl).to.include("https://github.com/login/oauth/authorize?");
      sinon.assert.calledWith(tempStateStore.createTempState, "u", sinon.match.string, sinon.match({
        continuation: { kind: "github_app_installation_link", installationId: "42" },
      }));
      sinon.assert.notCalled(integrationAppService.connectIntegrationIfAbsent);
    });
  });

  describe("handleAppOAuthAuthorize", () => {
    it("should throw if redirectUri is invalid", async () => {
      configService.getStringArray.withArgs("frontendAllowedUrls").returns(["/allowed"]);
      await expect(service.handleAppOAuthAuthorize("u", "/notallowed")).to.be.rejectedWith(AppError);
    });

    it("should return a valid GitHub OAuth URL", async () => {
      // Use full URLs for allowedUrls and redirectUri
      const allowedUrl = "http://localhost:3000/allowed";
      configService.getStringArray.withArgs("frontendAllowedUrls").returns([allowedUrl]);
      configService.getString.withArgs('integrations.github.app.clientId').returns("cid");
      configService.getString.withArgs('integrations.github.app.oauthRedirectUri').returns(allowedUrl);
      tempStateStore.createTempState.resolves();

      const result = await service.handleAppOAuthAuthorize("u", allowedUrl);
      expect(result.redirectUrl).to.include("https://github.com/login/oauth/authorize");
      expect(result.redirectUrl).to.include("client_id=cid");
    });
  });

  describe("handleAppOAuthCallback", () => {
    it("should redirect if stateStr is missing", async () => {
      configService.getOptionalString.withArgs('frontendRedirectUrl').returns("/home");
      const result = await service.handleAppOAuthCallback("code", "", "ip");
      expect(result.redirect).to.equal("/home");
    });

    it("should throw if temp state is missing", async () => {
      tempStateStore.consumeTempState.resolves(null);
      await expect(service.handleAppOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });

    it("should throw if redirectUri is missing", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState({ redirectUri: undefined }));
      await expect(service.handleAppOAuthCallback("code", "state", "ip")).to.be.rejectedWith(AppError);
    });

    it("should connect integration and delete temp state", async () => {
      tempStateStore.consumeTempState.resolves(fakeTempState());
      configService.getString.returns("client");
      githubService.exchangeAppOAuthCodeForToken.resolves({ access_token: "tok", refresh_token: "ref", scope: "repo", expires_in: 3600 });
      githubService.fetchUserInfo.resolves({ id: 123, login: "bob" });
      integrationAppService.connectIntegration.resolves();
      tempStateStore.deleteTempState.resolves();

      const result = await service.handleAppOAuthCallback("code", "state", "ip");
      expect(result.redirect).to.equal("/allowed");
      sinon.assert.calledWith(integrationAppService.connectIntegration, "u", "github", "123", "bob", sinon.match.object, "state");
      sinon.assert.calledWith(tempStateStore.deleteTempState, "t");
      sinon.assert.calledWith(tempStateStore.deleteTempState, "state");
    });

    it("completes a pending installation link after GitHub user authorization", async () => {
      const appOAuth = fakeCredential({ id: "app-user", authType: "app_oauth", providerAccountId: "123" });
      tempStateStore.consumeTempState.resolves(fakeTempState({
        continuation: { kind: "github_app_installation_link", installationId: "42" },
      }));
      configService.getString.returns("client");
      githubService.exchangeAppOAuthCodeForToken.resolves({
        access_token: "tok", refresh_token: "ref", scope: "repo", expires_in: 3600,
      });
      githubService.fetchUserInfo.resolves({ id: 123, login: "bob" });
      githubService.getInstallationInfo.resolves({
        account: { id: 9, login: "gaia", type: "Organization" },
        permissions: { contents: "write" }, repository_selection: "selected",
      });
      tokenStore.getTokens.resolves([appOAuth]);
      appUserAuthorization.requireInstallation.resolves({
        credential: appOAuth,
        installation: {
          id: "42", accountLogin: "gaia", accountType: "Organization", accountId: "9",
          permissions: { contents: "write" },
        },
      });

      expect((await service.handleAppOAuthCallback("code", "state", "ip")).redirect).to.equal("/allowed");
      sinon.assert.calledWith(integrationAppService.connectIntegrationIfAbsent, "u", "github", "42", "gaia", sinon.match.object);
    });
  });

  describe("startAppOAuthFlow", () => {
    it("should throw if redirectUri is invalid", async () => {
      configService.getStringArray.withArgs("frontendAllowedUrls").returns(["/allowed"]);
      await expect(service.startAppOAuthFlow("u", "challenge", "/notallowed")).to.be.rejectedWith(AppError);
    });

    it("should create temp state and return txnId", async () => {
      const allowedUrl = "http://localhost:3000/allowed";
      configService.getStringArray.withArgs("frontendAllowedUrls").returns([allowedUrl]);
      tempStateStore.createTempState.resolves();
      const result = await service.startAppOAuthFlow("u", "challenge", allowedUrl);
      expect(result.txnId).to.be.a("string");
    });
  });

  describe("getAppOAuthUrl", () => {
    it("should throw if temp state not found or user mismatch", async () => {
      tempStateStore.getTempState.resolves(null);
      await expect(service.getAppOAuthUrl("u", "txn")).to.be.rejectedWith(AppError);

      tempStateStore.getTempState.resolves(fakeTempState({ userId: "other" }));
      await expect(service.getAppOAuthUrl("u", "txn")).to.be.rejectedWith(AppError);
    });

    it("should throw if redirectUri missing", async () => {
      tempStateStore.getTempState.resolves(fakeTempState({ redirectUri: undefined }));
      await expect(service.getAppOAuthUrl("u", "txn")).to.be.rejectedWith(AppError);
    });

    it("should return oauthUrl", async () => {
      tempStateStore.getTempState.resolves(fakeTempState());
      githubService.generateAppOAuthAuthorizationUrl.resolves({ url: "/oauth" });
      const result = await service.getAppOAuthUrl("u", "txn");
      expect(result.oauthUrl).to.equal("/oauth");
    });
  });

  describe("listAppInstallations", () => {
    it("should throw if no app_oauth credential found", async () => {
      tokenStore.getTokens.resolves([]);
      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError);
    });

    it("should refresh token if expired and fetch installations", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
        accessToken: "tok",
        refreshToken: "ref"
      });
      tokenStore.getTokens.resolves([appOAuth]);
      githubService.refreshOAuthToken.resolves({
        access_token: "newtok",
        refresh_token: "newref",
        expires_in: 3600,
        scope: "repo"
      });
      githubService.fetchUserInstallations.resolves([{ id: 1 }]);

      const result = await service.listAppInstallations("u");
      expect(result.installations).to.deep.equal([{ id: 1 }]);
      sinon.assert.calledWith(githubService.refreshOAuthToken, "ref");
      sinon.assert.calledWith(githubService.fetchUserInstallations, "newtok");
    });

    it("preserves the credential and returns unavailable when refresh fails transiently", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
        accessToken: "tok",
        refreshToken: "ref"
      });
      tokenStore.getTokens.resolves([appOAuth]);
      githubService.refreshOAuthToken.rejects(new Error("fail"));
      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError, 'temporarily unavailable');
      sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
      sinon.assert.notCalled(tokenStore.markReconnectRequired);
    });

    it("notifies only the refresh lease owner after permanent provider rejection", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
      });
      tokenStore.getTokens.resolves([appOAuth]);
      tokenStore.refreshCredential.rejects(new OAuthRefreshRejectedError('provider_rejected_refresh', appOAuth, true));

      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError, 'was rejected');

      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    });

    it("logs only a sanitized category when reconnect notification creation fails", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
        providerAccountId: "sensitive-account-id",
        providerAccountUsername: "sensitive-login",
      });
      tokenStore.getTokens.resolves([appOAuth]);
      tokenStore.refreshCredential.rejects(new OAuthRefreshRejectedError(
        "provider_rejected_refresh",
        appOAuth,
        true,
      ));
      notificationAppService.createNotification.rejects(new Error("sensitive provider response"));

      await expect(service.listAppInstallations("sensitive-user-id"))
        .to.be.rejectedWith(AppError, "was rejected");

      sinon.assert.calledWithExactly(
        loggerService.warn,
        "[GithubIntegrationAppService] Failed to create reconnect-required notification",
        { reason: "refresh_failed", category: "notification_unavailable" },
      );
      const serializedLog = JSON.stringify(loggerService.warn.firstCall.args);
      expect(serializedLog).not.to.include("sensitive-user-id");
      expect(serializedLog).not.to.include("sensitive-account-id");
      expect(serializedLog).not.to.include("sensitive-login");
      expect(serializedLog).not.to.include("sensitive provider response");
    });

    it("should throw if no refresh token", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
        accessToken: "tok",
        refreshToken: undefined
      });
      tokenStore.getTokens.resolves([appOAuth]);
      tokenStore.markReconnectRequired.resolves(appOAuth);
      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError);
      sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
      sinon.assert.calledOnce(tokenStore.markReconnectRequired);
    });

    it("does not create duplicate reconnect notifications when the token is already marked as reconnect-required", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() - 1000),
        accessToken: "tok",
        refreshToken: undefined,
        metadata: {
          reconnectRequired: true,
          reconnectRequiredReason: 'no_refresh_token',
        },
      });
      tokenStore.getTokens.resolves([appOAuth]);
      tokenStore.markReconnectRequired.resolves(null);

      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError);

      sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
      sinon.assert.calledOnce(tokenStore.markReconnectRequired);
    });

    it("should throw AppError with code fetch_installations_failed if githubService.fetchUserInstallations throws", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() + 10000),
        accessToken: "tok"
      });
      tokenStore.getTokens.resolves([appOAuth]);
      githubService.fetchUserInstallations.rejects(new Error("github api fail"));

      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError)
        .and.eventually.have.property("code", "fetch_installations_failed");
    });

    it("should fetch installations if token is valid", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() + 10000),
        accessToken: "tok"
      });
      tokenStore.getTokens.resolves([appOAuth]);
      githubService.fetchUserInstallations.resolves([{ id: 1 }]);
      const result = await service.listAppInstallations("u");
      expect(result.installations).to.deep.equal([{ id: 1 }]);
      sinon.assert.calledWith(githubService.fetchUserInstallations, "tok");
    });

    it("should throw if fetch installations fails", async () => {
      const appOAuth = fakeCredential({
        authType: "app_oauth",
        expiresAt: new Date(Date.now() + 10000),
        accessToken: "tok"
      });
      tokenStore.getTokens.resolves([appOAuth]);
      githubService.fetchUserInstallations.rejects(new Error("fail"));
      await expect(service.listAppInstallations("u")).to.be.rejectedWith(AppError);
    });
  });

  describe("linkAppInstallation", () => {
    it("should throw if missing required parameters", async () => {
      await expect(service.linkAppInstallation(undefined as any, "iid", "bob")).to.be.rejectedWith(AppError);
      await expect(service.linkAppInstallation("u", undefined as any, "bob")).to.be.rejectedWith(AppError);
      await expect(service.linkAppInstallation("u", "iid", undefined as any)).to.be.rejectedWith(AppError);
    });

    it("uses authoritative GitHub metadata and links a validated installation", async () => {
      configService.getOptionalString.withArgs('integrations.github.app.appSlug').returns(undefined);
      const appOAuth = fakeCredential({ id: "app-user", authType: "app_oauth", providerAccountId: "github-user" });
      appUserAuthorization.requireInstallation.resolves({
        credential: appOAuth,
        installation: {
          id: "42",
          accountLogin: "authoritative-name",
          accountType: "Organization",
          accountId: "123",
          permissions: { contents: "write" },
        },
      });
      githubService.getInstallationInfo.resolves({
        account: { id: 123, login: "authoritative-name", type: "Organization" },
        permissions: { contents: "write" },
        repository_selection: "selected",
      });
      tokenStore.getTokens.resolves([]);
      integrationAppService.connectIntegrationIfAbsent.resolves(true);

      const result = await service.linkAppInstallation("u", "42", "untrusted-name", "User");
      expect(result.success).to.equal(true);
      sinon.assert.calledWith(
        integrationAppService.connectIntegrationIfAbsent,
        "u",
        "github",
        "42",
        "authoritative-name",
        sinon.match({
          authType: "app_installation",
          metadata: sinon.match({ authorizingCredentialId: "app-user", githubUserId: "github-user" }),
        }),
      );
    });

    it("treats same-user relinking as idempotent", async () => {
      const appOAuth = fakeCredential({ id: "app-user", authType: "app_oauth" });
      const existing = fakeCredential({ authType: "app_installation", providerAccountId: "42" });
      appUserAuthorization.requireInstallation.resolves({
        credential: appOAuth,
        installation: {
          id: "42", accountLogin: "bob", accountType: "User", accountId: "123", permissions: {},
        },
      });
      githubService.getInstallationInfo.resolves({
        account: { id: 123, login: "bob", type: "User" }, permissions: {}, repository_selection: "selected",
      });
      tokenStore.getTokens.resolves([existing]);
      tokenStore.updateCredentialMetadata.resolves(existing);

      expect((await service.linkAppInstallation("u", "42", "bob")).success).to.equal(true);
      sinon.assert.notCalled(integrationAppService.connectIntegrationIfAbsent);
      sinon.assert.calledOnce(tokenStore.updateCredentialMetadata);
    });
  });

  describe("handleAppInstallation", () => {
    it("should throw if redirectUri is invalid", async () => {
      configService.getStringArray.withArgs("frontendAllowedUrls").returns(["/allowed"]);
      await expect(service.handleAppInstallation("u", "/notallowed")).to.be.rejectedWith(AppError);
    });

    it("should return installUrl", async () => {
      const allowedUrl = "http://localhost:3000/allowed";
      configService.getStringArray.withArgs("frontendAllowedUrls").returns([allowedUrl]);
      githubService.generateAppInstallationUrl.resolves({ url: "/install" });
      const result = await service.handleAppInstallation("u", allowedUrl);
      expect(result.installUrl).to.equal("/install");
    });
  });

  describe("startAppInstallFlow", () => {
    it("should throw if redirectUri is invalid", async () => {
      configService.getStringArray.withArgs("frontendAllowedUrls").returns(["/allowed"]);
      await expect(service.startAppInstallFlow("u", "challenge", "/notallowed")).to.be.rejectedWith(AppError);
    });

    it("should create temp state and return txnId", async () => {
      const allowedUrl = "http://localhost:3000/allowed";
      configService.getStringArray.withArgs("frontendAllowedUrls").returns([allowedUrl]);
      tempStateStore.createTempState.resolves();
      const result = await service.startAppInstallFlow("u", "challenge", allowedUrl);
      expect(result.txnId).to.be.a("string");
    });
  });

  describe("getAppInstallUrl", () => {
    it("should throw if missing required parameters", async () => {
      await expect(service.getAppInstallUrl(undefined as any, "txn")).to.be.rejectedWith(AppError);
      await expect(service.getAppInstallUrl("u", undefined as any)).to.be.rejectedWith(AppError);
      await expect(service.getAppInstallUrl("u", "txn")).to.be.rejectedWith(AppError);
    });

    it("should throw if temp state not found or user mismatch", async () => {
      tempStateStore.getTempState.resolves(null);
      await expect(service.getAppInstallUrl("u", "txn")).to.be.rejectedWith(AppError);

      tempStateStore.getTempState.resolves(fakeTempState({ userId: "other" }));
      await expect(service.getAppInstallUrl("u", "txn")).to.be.rejectedWith(AppError);
    });

    it("should throw if redirectUri missing", async () => {
      tempStateStore.getTempState.resolves(fakeTempState({ redirectUri: undefined }));
      await expect(service.getAppInstallUrl("u", "txn")).to.be.rejectedWith(AppError);
    });

    it("should return installUrl for github", async () => {
      tempStateStore.getTempState.resolves(fakeTempState());
      githubService.generateAppInstallationUrl.resolves({ url: "/install" });
      const result = await service.getAppInstallUrl("u", "txn");
      expect(result.installUrl).to.equal("/install");
    });
  });
  it('refuses every App entry point on OAuth-only configuration before any state or provider work', async () => {
    configService.getOptionalString.callsFake(path => String(path).startsWith('integrations.github.oauth.') ? 'configured' : undefined);
    const calls = [
      () => service.handleAppSetupCallback('state', '123'),
      () => service.handleAppOAuthAuthorize('u', '/allowed'),
      () => service.handleAppOAuthCallback('code', 'state', 'ip'),
      () => service.startAppOAuthFlow('u', 'challenge', '/allowed'),
      () => service.getAppOAuthUrl('u', 'txn'),
      () => service.listAppInstallations('u'),
      () => service.linkAppInstallation('u', '123', 'owner'),
      () => service.handleAppInstallation('u', '/allowed'),
      () => service.startAppInstallFlow('u', 'challenge', '/allowed'),
      () => service.getAppInstallUrl('u', 'txn'),
    ];
    for (const call of calls) {
      await assert.rejects(call(), { statusCode: 503, code: 'integration_method_unavailable' });
    }
    sinon.assert.notCalled(tempStateStore.consumeTempState);
    sinon.assert.notCalled(tempStateStore.createTempState);
    sinon.assert.notCalled(tempStateStore.getTempState);
    sinon.assert.notCalled(tokenStore.getTokens);
    sinon.assert.notCalled(githubService.exchangeAppOAuthCodeForToken);
    sinon.assert.notCalled(githubService.getInstallationInfo);
    sinon.assert.notCalled(appUserAuthorization.requireInstallation);
  });

  it('refuses legacy callback on App-only configuration without consuming callback state', async () => {
    configService.getOptionalString.withArgs('integrations.github.oauth.clientId').returns(undefined);
    await assert.rejects(service.handleOAuthCallback('code', 'state', 'ip'), {
      statusCode: 503, code: 'integration_method_unavailable',
    });
    sinon.assert.notCalled(tempStateStore.consumeTempState);
    sinon.assert.notCalled(githubService.exchangeAppOAuthCodeForToken);
  });

  it('starts real App authorization with no legacy OAuth settings', async () => {
    configService.getOptionalString.callsFake(path => String(path).startsWith('integrations.github.app.') ? 'configured' : undefined);
    configService.getString.withArgs('integrations.github.app.clientId').returns('app-client');
    configService.getString.withArgs('integrations.github.app.oauthRedirectUri').returns('https://api.example.test/app/callback');
    configService.getStringArray.withArgs('frontendAllowedUrls').returns(['https://frontend.example.test']);
    const result = await service.handleAppOAuthAuthorize('u', 'https://frontend.example.test');
    const url = new URL(result.redirectUrl);
    expect(url.searchParams.get('client_id')).to.equal('app-client');
    expect(url.searchParams.get('redirect_uri')).to.equal('https://api.example.test/app/callback');
    sinon.assert.calledOnce(tempStateStore.createTempState);
  });

  it('allows App user OAuth and discovery without a server signer or slug, but refuses Link and Install', async () => {
    const values = new Map([
      ['integrations.github.app.clientId', 'app-client'],
      ['integrations.github.app.clientSecret', 'app-secret'],
      ['integrations.github.app.oauthRedirectUri', 'https://api.example.test/app/callback'],
    ]);
    configService.getOptionalString.callsFake(path => values.get(String(path)));
    configService.getStringArray.withArgs('frontendAllowedUrls').returns(['https://frontend.example.test']);
    await service.startAppOAuthFlow('u', 'challenge', 'https://frontend.example.test');
    tokenStore.getTokens.resolves([fakeCredential({ authType: 'app_oauth' })]);
    githubService.fetchUserInstallations.resolves([]);
    expect((await service.listAppInstallations('u')).installations).to.deep.equal([]);
    const unavailable = { statusCode: 503, code: 'integration_method_unavailable' };
    await assert.rejects(service.linkAppInstallation('u', '123', 'owner'), unavailable);
    await assert.rejects(service.handleAppInstallation('u', 'https://frontend.example.test'), unavailable);
    sinon.assert.notCalled(appUserAuthorization.requireInstallation);
    sinon.assert.notCalled(githubService.generateAppInstallationUrl);
    sinon.assert.notCalled(githubService.getInstallationInfo);
  });

});
