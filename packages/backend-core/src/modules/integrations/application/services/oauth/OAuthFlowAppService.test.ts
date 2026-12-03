import assert from 'node:assert/strict';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { OAuthFlowAppService } from "./OAuthFlowAppService.js";
import { OAuthTempStateStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { TwitterToolService } from "../../../../../core/infrastructure/ai/tools/implementations/twitter/TwitterToolService.js";
import { GithubService } from "../../../../../core/infrastructure/ai/tools/implementations/github/GithubService.js";
import { SpotifyToolService } from "../../../../../core/infrastructure/ai/tools/implementations/spotify/SpoitifyToolService.js";
import { ConfigService } from "@gaia-framework/config";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { OAuthTempState } from "../../../../../shared/domain/models/OAuthTempState.js";
import { OAuthTempStateAppService } from "./OAuthTempStateAppService.js";

use(chaiAsPromised);

describe("OAuthFlowAppService", () => {
  let tempStateStore: sinon.SinonStubbedInstance<OAuthTempStateStore>;
  let twitterToolService: sinon.SinonStubbedInstance<TwitterToolService>;
  let githubService: sinon.SinonStubbedInstance<GithubService>;
  let spotifyToolService: sinon.SinonStubbedInstance<SpotifyToolService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let service: OAuthFlowAppService;
  let sandbox: sinon.SinonSandbox;

  const fakeTempState: OAuthTempState = {
    state: "txn1",
    userId: "u1",
    expiresAt: Date.now() + 10000,
    createdAt: new Date(),
    redirectUri: "https://allowed.com"
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    tempStateStore = sandbox.createStubInstance(OAuthTempStateAppService);
    twitterToolService = sandbox.createStubInstance(TwitterToolService);
    githubService = sandbox.createStubInstance(GithubService);
    spotifyToolService = sandbox.createStubInstance(SpotifyToolService);
    configService = sandbox.createStubInstance(ConfigService);

    configService.getStringArray.returns(["https://allowed.com"]);
    configService.getOptionalString.callsFake(path => String(path).endsWith('.privateKeyPath') ? undefined : 'configured');
    configService.getOptionalBoolean.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return key.startsWith("integrations.") && key.endsWith(".enabled");
    }
    );
    service = new OAuthFlowAppService(
      tempStateStore,
      twitterToolService,
      githubService,
      spotifyToolService,
      configService
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("startOAuthFlow", () => {
    it("should create temp state and return oauthUrl for github", async () => {
      githubService.generateAuthorizationUrl.resolves({ url: "github-url" });
      tempStateStore.createTempState.resolves();

      const result = await service.startOAuthFlow("u1", "github", "https://allowed.com");
      expect(result.oauthUrl).to.equal("github-url");
      sinon.assert.calledOnce(tempStateStore.createTempState);
    });

    it("should throw if redirectUri is not allowed", async () => {
      await expect(service.startOAuthFlow("u1", "github", "https://notallowed.com")).to.be.rejectedWith(AppError);
    });

    it("should throw if provider is unknown", async () => {
      await expect(service.startOAuthFlow("u1", "unknown", "https://allowed.com")).to.be.rejectedWith(AppError);
    });
  });

  describe("startIntegrationFlow", () => {
    it("should create temp state and return txnId", async () => {
      tempStateStore.createTempState.resolves();
      const result = await service.startIntegrationFlow("u1", "challenge", "https://allowed.com");
      expect(result.txnId).to.be.a("string");
      sinon.assert.calledOnce(tempStateStore.createTempState);
    });
  });

  describe("getProviderOAuthUrl", () => {
    it("should return oauthUrl for github", async () => {
      tempStateStore.getTempState.resolves(fakeTempState);
      githubService.generateAuthorizationUrl.resolves({ url: "github-url" });

      const result = await service.getProviderOAuthUrl("u1", "github", "txn1");
      expect(result.oauthUrl).to.equal("github-url");
    });

    it("should throw if missing parameters", async () => {
      await expect(service.getProviderOAuthUrl("", "github", "txn1")).to.be.rejectedWith(AppError);
    });

    it("should throw if temp state not found", async () => {
      tempStateStore.getTempState.resolves(null);
      await expect(service.getProviderOAuthUrl("u1", "github", "txn1")).to.be.rejectedWith(AppError);
    });

    it("should throw if redirectUri missing", async () => {
      tempStateStore.getTempState.resolves({
        ...fakeTempState,
        redirectUri: undefined
      });
      await expect(service.getProviderOAuthUrl("u1", "github", "txn1")).to.be.rejectedWith(AppError);
    });

    it("should throw if provider is unknown", async () => {
      tempStateStore.getTempState.resolves(fakeTempState);
      await expect(service.getProviderOAuthUrl("u1", "unknown", "txn1")).to.be.rejectedWith(AppError);
    });
  });

  describe("listAvailableIntegrations", () => {
    it("should return enabled integrations", async () => {
      const result = await service.listAvailableIntegrations();
      expect(result.integrations).to.be.an("array");
      expect(result.integrations.some(i => i.provider === "github")).to.equal(true);
    });

    it("should return an empty list when every integration is disabled", async () => {
      configService.getOptionalBoolean.returns(false);

      const result = await service.listAvailableIntegrations();

      expect(result.integrations).to.deep.equal([]);
    });
  });
  it('advertises each user flow only when its own material is available', async () => {
    configService.getOptionalString.returns(undefined);
    const set = (fields: readonly string[]) => {
      for (const field of fields) configService.getOptionalString.withArgs(`integrations.github.${field}`).returns('configured');
    };
    set(['app.clientId', 'app.clientSecret', 'app.oauthRedirectUri']);
    let github = (await service.listAvailableIntegrations()).integrations.find(i => i.provider === 'github');
    expect(github).to.include({ supportsOAuthFlow: false, supportsAppOAuthFlow: true,
      supportsAppInstallFlow: false, supportsAppInstallationLink: false });
    set(['app.appId', 'app.privateKey']);
    github = (await service.listAvailableIntegrations()).integrations.find(i => i.provider === 'github');
    expect(github).to.include({ supportsAppOAuthFlow: true, supportsAppInstallationLink: true, supportsAppInstallFlow: false });
    set(['app.appSlug']);
    github = (await service.listAvailableIntegrations()).integrations.find(i => i.provider === 'github');
    expect(github.supportsAppInstallFlow).to.equal(true);
  });

  it('keeps legacy OAuth selectable with optional bot, webhook or signer roles without App-user buttons', async () => {
    configService.getOptionalString.returns(undefined);
    for (const field of ['clientId', 'clientSecret', 'redirectUri']) {
      configService.getOptionalString.withArgs(`integrations.github.oauth.${field}`).returns('configured');
    }
    for (const field of ['appSlug', 'webhookSecret', 'appId', 'privateKeyPath']) {
      configService.getOptionalString.withArgs(`integrations.github.app.${field}`).returns('configured');
    }
    const github = (await service.listAvailableIntegrations()).integrations.find(i => i.provider === 'github');
    expect(github).to.include({ supportsOAuthFlow: true, supportsAppOAuthFlow: false,
      supportsAppInstallFlow: false, supportsAppInstallationLink: false });
  });

  it('does not advertise a human authorization flow for an independent signer or verifier', async () => {
    configService.getOptionalString.returns(undefined);
    for (const field of ['appId', 'privateKey', 'webhookSecret']) {
      configService.getOptionalString.withArgs(`integrations.github.app.${field}`).returns('configured');
    }
    expect((await service.listAvailableIntegrations()).integrations.some(i => i.provider === 'github')).to.equal(false);
  });

  it('refuses unavailable legacy OAuth before creating or reading state or invoking GitHub', async () => {
    configService.getOptionalString.withArgs('integrations.github.oauth.clientId').returns('');
    const unavailable = { statusCode: 503, code: 'integration_method_unavailable' };
    await assert.rejects(service.startOAuthFlow('u1', 'github', 'https://allowed.com'), unavailable);
    await assert.rejects(service.getProviderOAuthUrl('u1', 'github', 'txn1'), unavailable);
    sinon.assert.notCalled(tempStateStore.createTempState);
    sinon.assert.notCalled(tempStateStore.getTempState);
    sinon.assert.notCalled(githubService.generateAuthorizationUrl);
  });

  it('hides disabled GitHub and refuses direct OAuth starts despite complete credentials', async () => {
    configService.getOptionalBoolean.withArgs('integrations.github.enabled').returns(false);
    expect((await service.listAvailableIntegrations()).integrations.some(i => i.provider === 'github')).to.equal(false);
    await assert.rejects(service.startOAuthFlow('u1', 'github', 'https://allowed.com'), {
      statusCode: 503, code: 'integration_method_unavailable',
    });
    sinon.assert.notCalled(tempStateStore.createTempState);
    sinon.assert.notCalled(githubService.generateAuthorizationUrl);
  });

});
