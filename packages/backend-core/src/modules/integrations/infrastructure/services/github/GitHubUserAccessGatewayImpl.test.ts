import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { ConfigService } from "@gaia-framework/config";
import {
  GitHubUserAccessDeniedError,
  GitHubUserAuthorizationRejectedError,
} from "../../../application/ports/providers/GitHubUserAccessGateway.js";
import { GitHubUserAccessGatewayImpl } from "./GitHubUserAccessGatewayImpl.js";

describe("GitHubUserAccessGatewayImpl", () => {
  before(() => use(chaiAsPromised));
  const config = {
    getString(key: string): string {
      return key.endsWith("clientId") ? "client-id" : "client-secret";
    },
  } as ConfigService;

  afterEach(() => sinon.restore());

  it("keeps the original decimal digits of a large repository ID", async () => {
    sinon.stub(globalThis, "fetch").resolves(new Response(
      '{"id":9007199254740993,"name":"tests","owner":{"login":"gaia"},"full_name":"gaia/tests","html_url":"https://github.com/gaia/tests"}',
    ));
    const repository = await new GitHubUserAccessGatewayImpl(config).getRepository("user-token", "gaia", "tests");
    expect(repository?.id).to.equal("9007199254740993");
  });

  it("lists only installations visible to the App user token", async () => {
    const request = sinon.stub(globalThis, "fetch").resolves(jsonResponse({ installations: [{
      id: 42,
      suspended_at: null,
      account: { id: 9, login: "gaia", type: "Organization" },
      permissions: { contents: "write" },
    }] }));

    const result = await new GitHubUserAccessGatewayImpl(config).listInstallations("user-token");

    expect(result).to.deep.equal([{
      id: "42", accountId: "9", accountLogin: "gaia", accountType: "Organization",
      permissions: { contents: "write" },
    }]);
    const [url, init] = request.firstCall.args;
    expect(String(url)).to.equal("https://api.github.com/user/installations?per_page=100&page=1");
    expect((init?.headers as Record<string, string>).Authorization).to.equal("Bearer user-token");
  });

  it("requires explicit unsuspended provider state, including when an installation remains visible", async () => {
    const request = sinon.stub(globalThis, "fetch");
    for (const state of [undefined, "2026-11-16T19:13:52Z", "", false, 0, {}, []]) {
      const row = installation(state);
      if (state === undefined) delete row.suspended_at;
      request.resolves(jsonResponse({ installations: [row] }));
      expect(await new GitHubUserAccessGatewayImpl(config).listInstallations("user-token")).to.deep.equal([]);
    }
    request.resolves(jsonResponse({ installations: [installation(null)] }));
    expect(await new GitHubUserAccessGatewayImpl(config).listInstallations("user-token")).to.have.length(1);
  });

  for (const stage of ["before", "during"] as const) {
    it(`refuses suspension ${stage} repository permission lookup even when permissions return 200`, async () => {
      let suspended = stage === "before", repositoryCalls = 0;
      const request = sinon.stub(globalThis, "fetch").callsFake(async input => {
        if (String(input).includes("/repositories")) {
          repositoryCalls++; suspended = true;
          return jsonResponse({ repositories: [{ name: "repo", full_name: "gaia/repo", private: true,
            html_url: "https://github.com/gaia/repo", owner: { login: "gaia" }, permissions: { pull: true, push: true } }] });
        }
        return jsonResponse({ installations: [installation(suspended ? "2026-11-16T19:13:52Z" : null)] });
      });
      await expect(new GitHubUserAccessGatewayImpl(config).listInstallationRepositories("user-token", "42"))
        .to.be.rejectedWith(GitHubUserAccessDeniedError);
      expect(repositoryCalls).to.equal(stage === "before" ? 0 : 1);
      expect(request.callCount).to.equal(stage === "before" ? 1 : 3);
    });
  }

  it("maps the user-visible repository permissions used for read and write checks", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async input => jsonResponse(String(input).includes("/repositories")
      ? { repositories: [{ name: "repo", full_name: "gaia/repo", private: true,
        html_url: "https://github.com/gaia/repo", description: null,
        owner: { login: "gaia" }, permissions: { pull: true, push: false } }] }
      : { installations: [installation(null)] }));

    const [repository] = await new GitHubUserAccessGatewayImpl(config)
      .listInstallationRepositories("user-token", "42");

    expect(repository).to.include({ fullName: "gaia/repo", canRead: true, canWrite: false });
  });

  it("loads authoritative human and App bot identities", async () => {
    const request = sinon.stub(globalThis, "fetch");
    request.onFirstCall().resolves(jsonResponse({ id: 7, login: "octocat", type: "User" }));
    request.onSecondCall().resolves(jsonResponse({ id: 9, login: "mygaia[bot]", type: "Bot" }));
    const gateway = new GitHubUserAccessGatewayImpl(config);

    expect(await gateway.getCurrentUser("user-token")).to.deep.equal({
      id: "7", login: "octocat", type: "User",
    });
    expect(await gateway.getUser("user-token", "mygaia[bot]")).to.deep.equal({
      id: "9", login: "mygaia[bot]", type: "Bot",
    });
    expect(String(request.secondCall.args[0])).to.equal("https://api.github.com/users/mygaia%5Bbot%5D");
  });

  it("rejects unsupported GitHub identity types", async () => {
    sinon.stub(globalThis, "fetch").resolves(jsonResponse({ id: 7, login: "organization", type: "Organization" }));
    await expect(new GitHubUserAccessGatewayImpl(config).getCurrentUser("user-token"))
      .to.be.rejectedWith("invalid account identity");
  });

  it("rejects malformed identity fields before they can become Git metadata", async () => {
    sinon.stub(globalThis, "fetch").resolves(jsonResponse({
      id: "7\nGIT_CONFIG_COUNT=1", login: "octocat\nmalformed", type: "User",
    }));
    await expect(new GitHubUserAccessGatewayImpl(config).getCurrentUser("user-token"))
      .to.be.rejectedWith("invalid account identity");
  });

  it("classifies a rejected user authorization without exposing the provider body", async () => {
    sinon.stub(globalThis, "fetch").resolves(new Response("sensitive provider response", { status: 401 }));

    await expect(new GitHubUserAccessGatewayImpl(config).listInstallations("user-token"))
      .to.be.rejectedWith(GitHubUserAuthorizationRejectedError);
  });

  it("keeps access denial distinct from credential rejection", async () => {
    sinon.stub(globalThis, "fetch").resolves(new Response("sensitive provider response", { status: 403 }));

    await expect(new GitHubUserAccessGatewayImpl(config).listInstallations("user-token"))
      .to.be.rejectedWith(GitHubUserAccessDeniedError);
  });

  it("refreshes expiring App user credentials using the configured App client", async () => {
    const request = sinon.stub(globalThis, "fetch").resolves(jsonResponse({
      access_token: "new-access", refresh_token: "new-refresh", expires_in: 28800,
      scope: "read:user read:org",
    }));

    const result = await new GitHubUserAccessGatewayImpl(config).refresh("refresh-token");

    expect(result.accessToken).to.equal("new-access");
    expect(result.refreshToken).to.equal("new-refresh");
    expect(result.scopes).to.deep.equal(["read:user", "read:org"]);
    const body = request.firstCall.args[1]?.body as URLSearchParams;
    expect(body.get("refresh_token")).to.equal("refresh-token");
    expect(body.get("client_id")).to.equal("client-id");
  });
});

function installation(suspendedAt: unknown): Record<string, unknown> {
  return { id: 42, suspended_at: suspendedAt, account: { id: 9, login: "gaia", type: "Organization" }, permissions: { contents: "write" } };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
