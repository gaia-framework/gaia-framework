import assert from 'node:assert/strict';
import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { ConfigService } from "@gaia-framework/config";
import type { OAuthTempStateStore, OAuthTokenStore } from "../../../../../../shared/interfaces/OauthTokenStore.js";
import type { GitHubAppProfileResolver } from '../../../../../../shared/integrations/github/GitHubAppProfile.js';
import type { GitHubCommitIdentityProvider } from "../../../../../../shared/integrations/github/GitHubCommitIdentityProvider.js";
import type { GitHubInteractiveCredentialProvider } from "../../../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js";
import { GithubService } from "./GithubService.js";

use(chaiAsPromised);

describe("GithubService human GitHub authority", () => {
  it("uses a user-scoped credential and requests repository read authority", async () => {
    const resolve = sinon.stub().resolves({ token: "user-token", strategy: "github_app_user" });
    const service = new GithubService(
      {} as LoggerService,
      {} as OAuthTempStateStore,
      {} as OAuthTokenStore,
      {} as ConfigService,
      { resolve } as GitHubInteractiveCredentialProvider,
      { resolve: sinon.stub() } as unknown as GitHubCommitIdentityProvider,
    );
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(new Response(JSON.stringify({
      id: 1,
      name: "repo",
      full_name: "owner/repo",
      private: true,
      html_url: "https://github.com/owner/repo",
      description: null,
      owner: { login: "owner" },
      default_branch: "main",
    }), { status: 200, headers: { "content-type": "application/json" } }));

    try {
      const result = await service.getRepositoryInfo({ owner: "owner", repo: "repo" }, "user-1");
      expect(result.fullName).to.equal("owner/repo");
    } finally {
      fetchStub.restore();
    }

    sinon.assert.calledOnceWithExactly(resolve, {
      userId: "user-1",
      repository: { owner: "owner", name: "repo" },
      operation: "read",
    });
  });

  it("authorizes the repository embedded in a pull-request content URL", async () => {
    const resolve = sinon.stub().resolves({ token: "user-token", strategy: "github_app_user" });
    const service = createService(resolve, {
      getTokens: sinon.stub().resolves([]),
    });
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(new Response(JSON.stringify({
      content: Buffer.from("hello").toString("base64"),
    }), { status: 200, headers: { "content-type": "application/json" } }));

    try {
      expect(await service.getDataFromContentUrl({
        url: "https://api.github.com/repos/owner/repo/contents/README.md?ref=abc123",
      }, "user-1")).to.equal("hello");
    } finally {
      fetchStub.restore();
    }

    sinon.assert.calledOnceWithExactly(resolve, {
      userId: "user-1",
      repository: { owner: "owner", name: "repo" },
      operation: "read",
    });
  });

  it("rejects an untrusted content URL before resolving credentials", async () => {
    const resolve = sinon.stub();
    const service = createService(resolve, { getTokens: sinon.stub().resolves([]) });

    await expect(service.getDataFromContentUrl({
      url: "https://api.github.com.evil.example/repos/owner/repo/contents/README.md",
    }, "user-1")).to.be.rejectedWith("Invalid GitHub content URL");
    sinon.assert.notCalled(resolve);
  });

  it("creates direct file commits with App identity, human co-author, and Run provenance", async () => {
    const resolveCredential = sinon.stub().resolves({ token: "user-token", strategy: "github_app_user" });
    const resolveIdentity = sinon.stub().resolves({
      app: { name: "mygaia[bot]", email: "1+mygaia[bot]@users.noreply.github.com" },
      human: { name: "example-owner", email: "2+example-owner@users.noreply.github.com" },
    });
    const config = {
      getString: sinon.stub().withArgs("frontendBaseUrl").returns("https://app.example.test/"),
    } as unknown as ConfigService;
    const service = createService(
      resolveCredential,
      { getTokens: sinon.stub().resolves([]) },
      resolveIdentity,
      config,
    );
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(new Response(JSON.stringify({
      content: { name: "result.txt", path: "result.txt", html_url: "https://github.com/owner/repo/blob/main/result.txt" },
    }), { status: 201, headers: { "content-type": "application/json" } }));

    try {
      await service.uploadFile({
        owner: "owner",
        repo: "repo",
        path: "result.txt",
        message: "Publish result",
        content: "hello",
      }, "user-1", {
        userId: "user-1",
        runId: "run-1",
        conversation: { id: "conversation-1" },
      });

      const body = JSON.parse(String((fetchStub.firstCall.args[1] as RequestInit).body));
      expect(body).to.include({
        message: [
          "Publish result",
          "",
          "Co-authored-by: example-owner <2+example-owner@users.noreply.github.com>",
          "GAIA-Run-Id: run-1",
          "GAIA-Run-URL: https://app.example.test/conversations/conversation-1",
        ].join("\n"),
      });
      expect(body.author).to.deep.equal({
        name: "mygaia[bot]",
        email: "1+mygaia[bot]@users.noreply.github.com",
      });
      expect(body.committer).to.deep.equal(body.author);
    } finally {
      fetchStub.restore();
    }

    sinon.assert.calledOnceWithExactly(resolveIdentity, {
      userId: "user-1",
      repository: { owner: "owner", name: "repo" },
    });
    sinon.assert.calledOnceWithExactly(resolveCredential, {
      userId: "user-1",
      repository: { owner: "owner", name: "repo" },
      operation: "write",
    });
  });

  it("rejects missing Run authority and caller-supplied provenance before resolving identities", async () => {
    const resolveCredential = sinon.stub();
    const resolveIdentity = sinon.stub();
    const service = createService(resolveCredential, {}, resolveIdentity);
    const params = {
      owner: "owner", repo: "repo", path: "result.txt", content: "hello", message: "Publish result",
    };

    await expect(service.uploadFile(params, "user-1"))
      .to.be.rejectedWith("require an owning Run");
    await expect(service.uploadFile({
      ...params,
      message: "Publish result\n\nGAIA-Run-Id: forged",
    }, "user-1", { userId: "user-1", runId: "run-1" }))
      .to.be.rejectedWith("reserved GAIA provenance trailers");

    sinon.assert.notCalled(resolveIdentity);
    sinon.assert.notCalled(resolveCredential);
  });
  it('refuses unconfigured provider methods before producing URLs or requesting tokens', async () => {
    const config = { getOptionalBoolean: sinon.stub().returns(true),
      getOptionalString: sinon.stub().returns(undefined) } as unknown as ConfigService;
    const service = createService(sinon.stub(), {}, sinon.stub(), config);
    const unavailable = { statusCode: 503, code: 'integration_method_unavailable' };
    await assert.rejects(service.generateAuthorizationUrl('u'), unavailable);
    await assert.rejects(service.generateAppOAuthAuthorizationUrl('u'), unavailable);
    await assert.rejects(service.generateAppInstallationUrl('u'), unavailable);
    await assert.rejects(service.refreshOAuthToken('not-used'), unavailable);
    await assert.rejects(service.getAppOctokit(), unavailable);
  });
  it('allows a server App signer without user OAuth, slug or webhook settings', async () => {
    const values = new Map([
      ['integrations.github.app.appId', '123'],
      ['integrations.github.app.privateKey', 'synthetic-key'],
    ]);
    const config = { getOptionalBoolean: sinon.stub().returns(true),
      getOptionalString: (path: string) => values.get(path),
      getString: (path: string) => values.get(path) } as unknown as ConfigService;
    expect(await createService(sinon.stub(), {}, sinon.stub(), config).getAppOctokit()).to.be.an('object');
  });

  it('uses the existing independent profile resolver for an App key path, without reading an inline key', async () => {
    const values = new Map([
      ['integrations.github.app.appId', '123'],
      ['integrations.github.app.privateKeyPath', '/protected/test-key.pem'],
    ]);
    const inline = sinon.stub().throws(new Error('Inline key fallback must not run'));
    const config = { getOptionalBoolean: sinon.stub().returns(true),
      getOptionalString: (path: string) => values.get(path), getString: inline } as unknown as ConfigService;
    const resolve = sinon.stub().resolves({ name: 'interactive', appId: '123', privateKey: 'synthetic-key' });
    expect(await createService(sinon.stub(), {}, sinon.stub(), config, { resolve }).getAppOctokit()).to.be.an('object');
    sinon.assert.calledOnceWithExactly(resolve, 'interactive');
    sinon.assert.notCalled(inline);
    resolve.rejects(new Error('Protected key unavailable'));
    await assert.rejects(createService(sinon.stub(), {}, sinon.stub(), config, { resolve }).getAppOctokit(),
      /Protected key unavailable/);
    sinon.assert.notCalled(inline);
  });
});

function createService(
  resolve: sinon.SinonStub,
  tokenStore: Partial<OAuthTokenStore>,
  resolveIdentity: sinon.SinonStub = sinon.stub(),
  config: ConfigService = {} as ConfigService,
  profiles?: GitHubAppProfileResolver,
): GithubService {
  return new GithubService(
    {} as LoggerService,
    {} as OAuthTempStateStore,
    tokenStore as OAuthTokenStore,
    config,
    { resolve } as GitHubInteractiveCredentialProvider,
    { resolve: resolveIdentity } as GitHubCommitIdentityProvider,
    profiles,
  );
}
