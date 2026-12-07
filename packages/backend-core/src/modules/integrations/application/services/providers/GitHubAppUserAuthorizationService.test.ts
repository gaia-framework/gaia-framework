import { expect } from "chai";
import sinon from "sinon";
import type { OAuthToken } from "../../../../../shared/domain/models/OAuthToken.js";
import type { OAuthTokenStore } from "../../../../../shared/interfaces/OauthTokenStore.js";
import { GitHubInteractiveCredentialError } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import type { GithubAppInstallationRepository } from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";
import type { GitHubUserAccessGateway } from "../../ports/providers/GitHubUserAccessGateway.js";
import { GitHubUserAccessDeniedError, GitHubUserAuthorizationRejectedError } from "../../ports/providers/GitHubUserAccessGateway.js";
import { GitHubAppUserAuthorizationService } from "./GitHubAppUserAuthorizationService.js";

describe("GitHubAppUserAuthorizationService", () => {
  let tokens: sinon.SinonStubbedInstance<OAuthTokenStore>;
  let github: sinon.SinonStubbedInstance<GitHubUserAccessGateway>;
  let installations: sinon.SinonStubbedInstance<GithubAppInstallationRepository>;
  let service: GitHubAppUserAuthorizationService;

  beforeEach(() => {
    tokens = stubInterface<OAuthTokenStore>([
      "getTokens", "refreshCredential", "markReconnectRequired", "updateCredentialMetadata",
    ]);
    github = stubInterface<GitHubUserAccessGateway>([
      "refresh", "listInstallations", "listInstallationRepositories", "getRepository", "getCurrentUser", "getUser",
    ]);
    installations = stubInterface<GithubAppInstallationRepository>(["get"]);
    service = new GitHubAppUserAuthorizationService(tokens, github, installations);
  });

  it("lists only identified readable repositories under the signed-in owner's installation", async () => {
    const user = credential({ id: "user-auth", authType: "app_oauth" });
    const link = credential({ id: "link", authType: "app_installation", providerAccountId: "42",
      metadata: { authorizingCredentialId: user.id } });
    tokens.getTokens.withArgs("user-1", "github").resolves([user, link]);
    tokens.getTokens.withArgs("user-1", "github", "42").resolves([link]);
    tokens.getTokens.withArgs("user-1", "github", "99").resolves([]);
    installations.get.resolves(globalInstallation("active"));
    github.listInstallations.resolves([userInstallation()]);
    const repo = { id: "7", fullName: "gaia/app", owner: "gaia", name: "app",
      private: true, htmlUrl: "", canRead: true, canWrite: false };
    github.listInstallationRepositories.resolves([repo, { ...repo, id: "8", canRead: false }, { ...repo, id: undefined }]);

    expect(await service.listReadableRepositories("user-1", "42")).to.deep.equal([{ id: "7", fullName: "gaia/app" }]);
    await expect(service.listReadableRepositories("user-1", "99")).to.be.rejectedWith(GitHubInteractiveCredentialError);
    sinon.assert.calledOnceWithExactly(github.listInstallationRepositories, "access", "42");
  });

  it("uses the private bound App user credential for an active shared installation", async () => {
    const userAuthority = credential({ id: "app-user", authType: "app_oauth" });
    const link = credential({
      id: "link", authType: "app_installation", providerAccountId: "42",
      metadata: { authorizingCredentialId: "app-user" },
    });
    tokens.getTokens.resolves([userAuthority, link]);
    installations.get.resolves(globalInstallation("active"));
    github.listInstallations.resolves([userInstallation()]);

    expect(await service.requireLinkedAuthorization("user-1", link)).to.equal(userAuthority);
  });

  it("blocks execution while the global installation is suspended", async () => {
    const link = credential({ authType: "app_installation", providerAccountId: "42" });
    installations.get.resolves(globalInstallation("suspended"));

    await expect(service.requireLinkedAuthorization("user-1", link))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "unavailable");
    sinon.assert.notCalled(tokens.getTokens);
  });

  it("requires reauthorization when multiple user credentials can see a legacy link", async () => {
    const link = credential({ authType: "app_installation", providerAccountId: "42" });
    tokens.getTokens.resolves([
      credential({ id: "first", authType: "app_oauth" }),
      credential({ id: "second", authType: "app_oauth" }),
    ]);
    installations.get.resolves(globalInstallation("active"));
    github.listInstallations.resolves([userInstallation()]);

    await expect(service.requireLinkedAuthorization("user-1", link))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "Reconnect GitHub");
    sinon.assert.notCalled(tokens.updateCredentialMetadata);
  });

  it("fails closed when a legacy-link metadata claim loses its compare-and-set", async () => {
    const userAuthority = credential({ id: "app-user", authType: "app_oauth" });
    const link = credential({ id: "link", authType: "app_installation", providerAccountId: "42" });
    tokens.getTokens.onFirstCall().resolves([userAuthority]);
    tokens.getTokens.onSecondCall().resolves([userAuthority]);
    tokens.getTokens.onThirdCall().resolves([
      credential({ ...link, metadata: { authorizingCredentialId: "other-user" } }),
    ]);
    installations.get.resolves(globalInstallation("active"));
    github.listInstallations.resolves([userInstallation()]);
    tokens.updateCredentialMetadata.resolves(null);

    await expect(service.requireLinkedAuthorization("user-1", link))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "changed");
  });

  it("enforces effective write permission within the user-visible repository intersection", async () => {
    const userAuthority = credential({ authType: "app_oauth" });
    github.listInstallationRepositories.resolves([{
      owner: "gaia", name: "repo", fullName: "gaia/repo", private: true,
      htmlUrl: "https://github.com/gaia/repo", canRead: true, canWrite: false,
    }]);

    await expect(service.requireRepository(userAuthority, "42", "gaia", "repo", true))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "write access");
  });

  it("does not mark a valid credential for reconnect when GitHub denies installation access", async () => {
    const userAuthority = credential({ authType: "app_oauth" });
    tokens.getTokens.resolves([userAuthority]);
    github.listInstallations.rejects(new GitHubUserAccessDeniedError());

    await expect(service.listInstallations("user-1"))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "denied access");

    sinon.assert.notCalled(tokens.markReconnectRequired);
  });

  it("marks a credential reconnect-required when identity resolution is rejected", async () => {
    const userAuthority = credential({ authType: "app_oauth" });
    github.getCurrentUser.rejects(new GitHubUserAuthorizationRejectedError());

    await expect(service.requireIdentity(userAuthority))
      .to.be.rejectedWith(GitHubInteractiveCredentialError, "renewed");

    sinon.assert.calledOnceWithExactly(
      tokens.markReconnectRequired,
      userAuthority,
      "provider_rejected_authorization",
    );
  });
});

function credential(overrides: Partial<OAuthToken> = {}): OAuthToken {
  return {
    id: "credential", authType: "oauth", userId: "user-1", provider: "github",
    providerAccountId: "github-user", providerAccountUsername: "octocat",
    accessToken: "access", refreshToken: "refresh", createdAt: new Date(), updatedAt: new Date(),
    metadata: {}, ...overrides,
  };
}

function userInstallation() {
  return {
    id: "42", accountLogin: "gaia", accountType: "Organization", accountId: "9",
    permissions: { contents: "write" },
  } as const;
}

function globalInstallation(status: "active" | "suspended") {
  const now = new Date();
  return {
    appProfile: "interactive", providerInstallationId: "42", providerAccountId: "9",
    providerAccountLogin: "gaia", providerAccountType: "Organization",
    repositorySelection: "selected" as const, permissions: {}, status,
    statusChangedAt: now, installedAt: now, suspendedAt: status === "suspended" ? now : null,
    deletedAt: null, lastVerifiedAt: now, createdAt: now, updatedAt: now,
  };
}

function stubInterface<T>(methods: readonly string[]): sinon.SinonStubbedInstance<T> {
  return Object.fromEntries(methods.map(method => [method, sinon.stub()])) as sinon.SinonStubbedInstance<T>;
}
