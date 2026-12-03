import { expect } from "chai";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import type { GitHubInteractiveCredentialProvider } from "../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import type { GitHubUserAccessGateway } from "../../../application/ports/providers/GitHubUserAccessGateway.js";
import { GitHubCommitIdentityProviderImpl } from "./GitHubCommitIdentityProviderImpl.js";

describe("GitHubCommitIdentityProviderImpl", () => {
  let credentials: sinon.SinonStubbedInstance<GitHubInteractiveCredentialProvider>;
  let github: sinon.SinonStubbedInstance<GitHubUserAccessGateway>;
  let config: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    credentials = { resolve: sinon.stub() } as never;
    github = { getCurrentUser: sinon.stub(), getUser: sinon.stub() } as never;
    config = { getOptionalString: sinon.stub() } as never;
    credentials.resolve.resolves({
      token: "user-token", strategy: "github_app_user", identity: { id: "7", login: "example-user" },
    });
    github.getUser.resolves({ id: "99", login: "mygaia[bot]", type: "Bot" });
    config.getOptionalString.withArgs("integrations.github.app.appSlug").returns("mygaia");
  });

  afterEach(() => sinon.restore());

  it("uses authoritative GitHub IDs for App and human noreply identities", async () => {
    const provider = new GitHubCommitIdentityProviderImpl(credentials, github, config);
    const result = await provider.resolve({ userId: "user-1", repository: { owner: "gaia", name: "repo" } });

    expect(result).to.deep.equal({
      app: { name: "mygaia[bot]", email: "99+mygaia[bot]@users.noreply.github.com" },
      human: { name: "example-user", email: "7+example-user@users.noreply.github.com" },
    });
    sinon.assert.calledOnceWithExactly(credentials.resolve, {
      userId: "user-1", repository: { owner: "gaia", name: "repo" }, operation: "write",
      includeIdentity: true,
    });
  });

  it("caches only the validated App bot identity", async () => {
    const provider = new GitHubCommitIdentityProviderImpl(credentials, github, config);
    await provider.resolve({ userId: "user-1", repository: { owner: "gaia", name: "repo" } });
    await provider.resolve({ userId: "user-1", repository: { owner: "gaia", name: "repo" } });

    sinon.assert.calledOnce(github.getUser);
  });

  it("fails closed when the configured account is not the App bot", async () => {
    github.getUser.resolves({ id: "99", login: "mygaia", type: "User" });
    await expect(new GitHubCommitIdentityProviderImpl(credentials, github, config).resolve({
      userId: "user-1", repository: { owner: "gaia", name: "repo" },
    })).to.be.rejectedWith("invalid");
  });

  it("fails without a configured App slug", async () => {
    config.getOptionalString.withArgs("integrations.github.app.appSlug").returns(undefined);
    await expect(new GitHubCommitIdentityProviderImpl(credentials, github, config).resolve({
      userId: "user-1", repository: { owner: "gaia", name: "repo" },
    })).to.be.rejectedWith("unavailable");
    sinon.assert.notCalled(github.getUser);
  });
});
