import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { GithubAppInstallationRepository } from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";
import { GitHubUserAccessGatewayImpl } from "./GitHubUserAccessGatewayImpl.js";
import type { OAuthToken } from "../../../../../shared/domain/models/OAuthToken.js";
import type { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GitHubAppUserAuthorizationService } from "../../../application/services/providers/GitHubAppUserAuthorizationService.js";
import { GitHubInteractiveCredentialProviderImpl } from "./GitHubInteractiveCredentialProviderImpl.js";

describe("GitHubInteractiveCredentialProviderImpl", () => {
  before(() => use(chaiAsPromised));
  let tokens: sinon.SinonStubbedInstance<OAuthTokenStore>;
  let appUsers: sinon.SinonStubbedInstance<GitHubAppUserAuthorizationService>;
  let provider: GitHubInteractiveCredentialProviderImpl;

  beforeEach(() => {
    tokens = { getTokens: sinon.stub() } as sinon.SinonStubbedInstance<OAuthTokenStore>;
    appUsers = sinon.createStubInstance(GitHubAppUserAuthorizationService);
    provider = new GitHubInteractiveCredentialProviderImpl(tokens, appUsers);
  });

  it("binds an explicit installation and stable repository to its authorized human credential", async () => {
    const primary = credential({ id: "broad", authType: "oauth", isPrimary: true });
    const link = credential({ id: "link", authType: "app_installation", providerAccountId: "7" });
    const user = credential({ id: "user-grant", authType: "app_oauth", accessToken: "fixture-user", providerAccountId: "88" });
    tokens.getTokens.resolves([primary, link, user]);
    appUsers.requireLinkedAuthorization.resolves(user);
    const repository = { id: "19", owner: "gaia", name: "demo", fullName: "gaia/demo", private: true,
      htmlUrl: "", canRead: true, canWrite: true };
    appUsers.requireRepository.resolves(repository);
    const request = { userId: "user-1", operation: "write" as const, installation: { id: "7", repositoryId: "19" },
      repository: { owner: "gaia", name: "demo" } };
    const granted = await provider.resolve(request);
    expect(granted.grantIdentity).to.equal(JSON.stringify(["link","7","19","user-grant","88"]));
    expect(granted.token).to.equal("fixture-user");
    sinon.assert.notCalled(appUsers.requireIdentity);
    appUsers.requireIdentity.resolves({ id: "88", login: "example-user", type: "User" });
    const identified = await provider.resolve({ ...request, includeIdentity: true });
    expect(identified.identity).to.deep.equal({ id: "88", login: "example-user" });
    sinon.assert.calledOnceWithExactly(appUsers.requireIdentity, user);
    sinon.assert.calledWithExactly(appUsers.requireRepository,user,"7","gaia","demo",true);
    appUsers.requireRepository.resolves({...repository, id:"20"});
    await expect(provider.resolve(request)).to.be.rejectedWith(GitHubInteractiveCredentialError);
    tokens.getTokens.resolves([primary]);
    await expect(provider.resolve(request)).to.be.rejectedWith(GitHubInteractiveCredentialError);
    sinon.assert.notCalled(appUsers.requireOAuthRepository);
  });

  it("preserves traditional OAuth as explicit human authority", async () => {
    tokens.getTokens.resolves([credential({ authType: "oauth", isPrimary: true })]);
    appUsers.requireOAuthRepository.resolves({
      owner: "gaia", name: "repo", fullName: "gaia/repo", private: true,
      htmlUrl: "https://github.com/gaia/repo", canRead: true, canWrite: true,
    });

    const result = await provider.resolve({
      userId: "user-1", operation: "write", repository: { owner: "gaia", name: "repo" },
    });

    expect(result.strategy).to.equal("oauth");
    expect(result.token).to.equal("access");
    sinon.assert.calledWith(appUsers.requireOAuthRepository, sinon.match.any, "gaia", "repo", true);
    sinon.assert.notCalled(appUsers.requireLinkedAuthorization);
  });

  it("resolves authoritative identity only when the caller requests commit metadata", async () => {
    const oauth = credential({ authType: "oauth", isPrimary: true });
    tokens.getTokens.resolves([oauth]);
    appUsers.requireOAuthRepository.resolves({
      owner: "gaia", name: "repo", fullName: "gaia/repo", private: true,
      htmlUrl: "https://github.com/gaia/repo", canRead: true, canWrite: true,
    });
    appUsers.requireIdentity.resolves({ id: "7", login: "example-user", type: "User" });

    const result = await provider.resolve({
      userId: "user-1", operation: "write", repository: { owner: "gaia", name: "repo" },
      includeIdentity: true,
    });

    expect(result.identity).to.deep.equal({ id: "7", login: "example-user" });
    sinon.assert.calledOnceWithExactly(appUsers.requireIdentity, oauth);
  });

  it("uses App user authority for an installation link without privileged fallback", async () => {
    const link = credential({ authType: "app_installation", providerAccountId: "42", isPrimary: true });
    const appUser = credential({ id: "app-user", authType: "app_oauth", accessToken: "user-token" });
    tokens.getTokens.resolves([link, appUser]);
    appUsers.requireLinkedAuthorization.resolves(appUser);
    appUsers.requireRepository.resolves({
      owner: "gaia", name: "repo", fullName: "gaia/repo", private: true,
      htmlUrl: "https://github.com/gaia/repo", canRead: true, canWrite: true,
    });

    const result = await provider.resolve({
      userId: "user-1", operation: "read", repository: { owner: "gaia", name: "repo" },
    });

    expect(result).to.include({ strategy: "github_app_user", token: "user-token" });
  });

  it("rechecks actual provider suspension after a successful credential without trusting stale local active state", async () => {
    const appUser = credential({ id: "app-user", authType: "app_oauth", accessToken: "private-user-token" });
    const link = credential({ authType: "app_installation", providerAccountId: "42", isPrimary: true,
      metadata: { authorizingCredentialId: "app-user" } });
    tokens.getTokens.resolves([link, appUser]);
    tokens.markReconnectRequired = sinon.stub();
    const local = { get: sinon.stub().resolves({ status: "active" }) } as sinon.SinonStubbedInstance<GithubAppInstallationRepository>;
    const config = sinon.createStubInstance(ConfigService);
    config.getString.throws(new Error("No refresh or App-private-key fallback permitted"));
    const real = new GitHubInteractiveCredentialProviderImpl(tokens,
      new GitHubAppUserAuthorizationService(tokens, new GitHubUserAccessGatewayImpl(config), local));
    let suspended = false, suspendDuringRepositories = false, repositoryCalls = 0;
    const request = sinon.stub(globalThis, "fetch").callsFake(async input => {
      if (String(input).includes("/repositories")) {
        repositoryCalls++; if (suspendDuringRepositories) suspended = true;
        return new Response(JSON.stringify({ repositories: [{ name: "repo", full_name: "gaia/repo", private: true,
          html_url: "https://github.com/gaia/repo", owner: { login: "gaia" }, permissions: { pull: true, push: true } }] }));
      }
      expect(String(input)).to.equal("https://api.github.com/user/installations?per_page=100&page=1");
      return new Response(JSON.stringify({ installations: [{ id: 42, suspended_at: suspended ? "2026-11-16T19:13:52Z" : null,
        account: { id: 9, login: "gaia", type: "Organization" }, permissions: { contents: "write" } }] }));
    });
    const operation = { userId: "user-1", operation: "read" as const, repository: { owner: "gaia", name: "repo" } };
    try {
      expect((await real.resolve(operation)).token).to.equal("private-user-token");
      suspended = true;
      await expect(real.resolve(operation)).to.be.rejectedWith(GitHubInteractiveCredentialError);
      expect(repositoryCalls).to.equal(1);
      suspended = false; suspendDuringRepositories = true;
      await expect(real.resolve(operation)).to.be.rejectedWith(GitHubInteractiveCredentialError);
      expect(repositoryCalls).to.equal(2);
      suspended = false; suspendDuringRepositories = false;
      expect((await real.resolve(operation)).token).to.equal("private-user-token");
      sinon.assert.notCalled(tokens.markReconnectRequired);
    } finally { request.restore(); }
  });

  it("does not select another account when the primary authorization is unusable", async () => {
    tokens.getTokens.resolves([
      credential({ authType: "app_oauth", isPrimary: true }),
      credential({ id: "fallback", authType: "oauth", accessToken: "broader-token" }),
    ]);

    await expect(provider.resolve({ userId: "user-1", operation: "list" }))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "cannot authorize");
  });
});

function credential(overrides: Partial<OAuthToken> = {}): OAuthToken {
  return {
    id: "credential", authType: "oauth", userId: "user-1", provider: "github",
    providerAccountId: "github-user", providerAccountUsername: "octocat",
    accessToken: "access", createdAt: new Date(), updatedAt: new Date(), metadata: {}, ...overrides,
  };
}
