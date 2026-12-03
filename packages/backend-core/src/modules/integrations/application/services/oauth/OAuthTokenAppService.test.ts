import { expect } from "chai";
import sinon from "sinon";
import { OAuthTokenAppService } from "./OAuthTokenAppService.js";
import { OAuthTokenRepository } from "../../../domain/ports/repositories/OAuthTokenRepository.js";
import { OAuthToken, IntegrationAuthType } from "../../../../../shared/domain/models/OAuthToken.js";
import { OAuthRefreshInProgressError, OAuthRefreshRejectedError, OAuthTokens } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { OAuthTokenRepositoryImpl } from "../../../infrastructure/persistence/repositories/OAuthTokenRepositoryImpl.js";

describe("OAuthTokenAppService", () => {
  let repo: sinon.SinonStubbedInstance<OAuthTokenRepository>;
  let service: OAuthTokenAppService;
  let sandbox: sinon.SinonSandbox;

  const fakeToken: OAuthToken = {
    id: "tok1",
    userId: "u1",
    provider: "github",
    providerAccountId: "accid",
    providerAccountUsername: "accuser",
    accessToken: "tok",
    refreshToken: "ref",
    expiresAt: new Date(Date.now() + 10000),
    scopes: ["repo"],
    isPrimary: true,
    authType: "oauth",
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date()
  };

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repo = sandbox.createStubInstance(OAuthTokenRepositoryImpl);
    service = new OAuthTokenAppService(repo);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("should get tokens", async () => {
    repo.getTokens.resolves([fakeToken]);
    const result = await service.getTokens("u1", "github", "accid");
    expect(result).to.deep.equal([fakeToken]);
    sinon.assert.calledWith(repo.getTokens, "u1", "github", "accid");
  });

  it("should store tokens", async () => {
    repo.storeTokens.resolves(fakeToken);
    const tokens: OAuthTokens & { authType?: IntegrationAuthType, metadata?: Record<string, any> } = {
      accessToken: "tok",
      refreshToken: "ref",
      expiresAt: new Date(Date.now() + 10000),
      scopes: ["repo"],
      authType: "oauth",
      metadata: { foo: "bar" }
    };
    const result = await service.storeTokens("u1", "github", "accid", "accuser", tokens);
    expect(result).to.deep.equal(fakeToken);
    sinon.assert.calledWith(repo.storeTokens, sinon.match({
      userId: "u1",
      provider: "github",
      providerAccountId: "accid",
      providerAccountUsername: "accuser",
      accessToken: "tok",
      refreshToken: "ref",
      expiresAt: sinon.match.instanceOf(Date),
      scopes: ["repo"],
      authType: "oauth",
      metadata: { foo: "bar" }
    }));
  });

  it("should find all by user", async () => {
    repo.findAllByUser.resolves([fakeToken]);
    const result = await service.findAllByUser("u1", "github");
    expect(result).to.deep.equal([fakeToken]);
    sinon.assert.calledWith(repo.findAllByUser, "u1", "github");
  });

  it("should delete tokens", async () => {
    repo.deleteTokens.resolves();
    await service.deleteTokens("u1", "github", "accid");
    sinon.assert.calledWith(repo.deleteTokens, "u1", "github", "accid");
  });

  it("should atomically store a credential only when absent", async () => {
    repo.storeTokensIfAbsent.resolves({ credential: fakeToken, created: true });
    const result = await service.storeTokensIfAbsent("u1", "github", "42", "org", {
      authType: "app_installation",
    } as any);
    expect(result).to.deep.equal({ credential: fakeToken, created: true });
  });

  it("should delete one credential only for its asserted owner", async () => {
    repo.deleteCredential.resolves();
    await service.deleteCredential("u1", "credential-1");
    sinon.assert.calledWith(repo.deleteCredential, "u1", "credential-1");
  });

  it("should delete tokens by providerAccountId", async () => {
    repo.deleteTokensByProviderAccountId.resolves();
    await service.deleteTokensByProviderAccountId("github", "accid");
    sinon.assert.calledWith(repo.deleteTokensByProviderAccountId, "github", "accid");
  });

  it("should delete tokens by providerAccountId or username", async () => {
    repo.deleteTokensByProviderAccountIdOrUsername.resolves();
    await service.deleteTokensByProviderAccountIdOrUsername("github", "accid", "accuser", "oauth");
    sinon.assert.calledWith(repo.deleteTokensByProviderAccountIdOrUsername, "github", "accid", "accuser", "oauth");
  });

  it("should set primary account", async () => {
    repo.setPrimaryAccount.resolves();
    await service.setPrimaryAccount("u1", "github", "accid");
    sinon.assert.calledWith(repo.setPrimaryAccount, "u1", "github", "accid");
  });

  it("should update metadata by providerAccountId", async () => {
    repo.updateMetadataByProviderAccountId.resolves();
    await service.updateMetadataByProviderAccountId("github", "accid", { foo: "bar" });
    sinon.assert.calledWith(repo.updateMetadataByProviderAccountId, "github", "accid", { foo: "bar" });
  });

  it("should update providerAccountUsername", async () => {
    repo.updateProviderAccountUsername.resolves();
    await service.updateProviderAccountUsername("github", "accid", "accuser");
    sinon.assert.calledWith(repo.updateProviderAccountUsername, "github", "accid", "accuser");
  });

  it("persists a refreshed credential only while owning the database lease", async () => {
    const claimed = { ...fakeToken, credentialVersion: 0, refreshLeaseToken: "lease" };
    const completed = { ...fakeToken, accessToken: "new-token", credentialVersion: 1 };
    repo.claimRefresh.resolves(claimed);
    repo.completeRefresh.resolves(completed);

    const result = await service.refreshCredential({ ...fakeToken, credentialVersion: 0 }, async () => ({
      accessToken: "new-token",
    }));

    expect(result).to.equal(completed);
    sinon.assert.calledOnce(repo.claimRefresh);
    sinon.assert.calledOnceWithMatch(repo.completeRefresh, "tok1", 0, sinon.match.string, {
      accessToken: "new-token",
    });
    sinon.assert.notCalled(repo.releaseRefresh);
  });

  it("renews refresh authority while a provider call is still running", async () => {
    const clock = sandbox.useFakeTimers();
    const claimed = { ...fakeToken, credentialVersion: 0, refreshLeaseToken: "lease" };
    const completed = { ...fakeToken, accessToken: "new-token", credentialVersion: 1 };
    repo.claimRefresh.resolves(claimed);
    repo.renewRefresh.resolves(true);
    repo.completeRefresh.resolves(completed);
    let resolveRefresh!: (tokens: OAuthTokens) => void;
    const providerResponse = new Promise<OAuthTokens>(resolve => { resolveRefresh = resolve; });

    const pending = service.refreshCredential(
      { ...fakeToken, credentialVersion: 0 },
      () => providerResponse,
    );
    await clock.tickAsync(5_100);
    sinon.assert.calledOnce(repo.renewRefresh);
    resolveRefresh({ accessToken: "new-token" });

    expect(await pending).to.equal(completed);
    sinon.assert.calledOnce(repo.completeRefresh);
  });

  it("does not persist a provider result after confirmed refresh lease loss", async () => {
    const clock = sandbox.useFakeTimers();
    repo.claimRefresh.resolves({ ...fakeToken, credentialVersion: 0, refreshLeaseToken: "lease" });
    repo.renewRefresh.resolves(false);
    let resolveRefresh!: (tokens: OAuthTokens) => void;
    const providerResponse = new Promise<OAuthTokens>(resolve => { resolveRefresh = resolve; });

    const pending = service.refreshCredential(
      { ...fakeToken, credentialVersion: 0 },
      () => providerResponse,
    );
    await clock.tickAsync(5_100);
    resolveRefresh({ accessToken: "unowned-token" });

    await expect(pending).to.be.rejectedWith("OAuth refresh authority was lost");
    sinon.assert.notCalled(repo.completeRefresh);
    sinon.assert.notCalled(repo.releaseRefresh);
  });

  it("reloads the winning credential instead of issuing a second refresh", async () => {
    const winner = { ...fakeToken, accessToken: "winner", credentialVersion: 1 };
    repo.claimRefresh.resolves(null);
    repo.findById.resolves(winner);
    const refresh = sandbox.stub().resolves({ accessToken: "loser" });

    const result = await service.refreshCredential({ ...fakeToken, credentialVersion: 0 }, refresh);

    expect(result).to.equal(winner);
    sinon.assert.notCalled(refresh);
    sinon.assert.notCalled(repo.completeRefresh);
  });

  it("releases its refresh lease when the provider is temporarily unavailable", async () => {
    repo.claimRefresh.resolves({ ...fakeToken, credentialVersion: 0, refreshLeaseToken: "lease" });
    repo.releaseRefresh.resolves();

    await expect(service.refreshCredential(
      { ...fakeToken, credentialVersion: 0 },
      async () => { throw new Error("provider unavailable"); },
    )).to.be.rejectedWith("provider unavailable");

    sinon.assert.calledOnce(repo.releaseRefresh);
  });

  it("persists a provider rejection and identifies the lease winner as notification owner", async () => {
    const claimed = { ...fakeToken, credentialVersion: 0, refreshLeaseToken: "lease" };
    const rejected = {
      ...fakeToken,
      credentialVersion: 1,
      metadata: { reconnectRequired: true, reconnectRequiredReason: 'provider_rejected_refresh' },
    };
    repo.claimRefresh.resolves(claimed);
    repo.rejectRefresh.resolves(rejected);

    let caught: unknown;
    try {
      await service.refreshCredential(
        { ...fakeToken, credentialVersion: 0 },
        async () => { throw new OAuthRefreshRejectedError('provider_rejected_refresh'); },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).to.be.instanceOf(OAuthRefreshRejectedError);
    expect((caught as OAuthRefreshRejectedError).notificationOwner).to.equal(true);
    expect((caught as OAuthRefreshRejectedError).credential).to.equal(rejected);
    sinon.assert.calledOnce(repo.rejectRefresh);
    sinon.assert.notCalled(repo.releaseRefresh);
  });

  it("reports refresh contention without treating it as provider rejection", async () => {
    repo.claimRefresh.resolves(null);
    repo.findById.resolves({ ...fakeToken, credentialVersion: 0, refreshLeaseToken: "other" });
    const clock = sandbox.useFakeTimers();
    const pending = service.refreshCredential({ ...fakeToken, credentialVersion: 0 }, sandbox.stub());
    await clock.tickAsync(2_100);

    await expect(pending).to.be.rejectedWith(OAuthRefreshInProgressError);
  });

  it("does not treat a released lease without a version advance as a completed refresh", async () => {
    repo.claimRefresh.resolves(null);
    repo.findById.resolves({ ...fakeToken, credentialVersion: 0, refreshLeaseToken: null });
    const clock = sandbox.useFakeTimers();
    const pending = service.refreshCredential({ ...fakeToken, credentialVersion: 0 }, sandbox.stub());
    await clock.tickAsync(2_100);

    await expect(pending).to.be.rejectedWith(OAuthRefreshInProgressError);
  });
});
