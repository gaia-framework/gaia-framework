import { expect } from "chai";
import sinon from "sinon";
import {
  CODE_REVIEW_REREVIEW_ACTION,
  OctokitGitHubCodeReviewGateway,
  renderCodeReviewSummary,
  renderFinding,
} from "./OctokitGitHubCodeReviewGateway.js";

const report = {
  overview: "Updates the review workflow.",
  changes: Object.freeze(["Updates source handling.", "Adds tests.", "Documents behavior."]),
  version: 1,
  generatedAt: new Date("2026-07-20T00:00:00Z"),
};
const profileResolver = {
  async resolve() {
    return {
      name: "codeReview",
      appId: "99",
      appSlug: "gaia-code-review-agent",
      privateKey: "test-private-key",
    };
  },
};

describe("OctokitGitHubCodeReviewGateway", () => {
  it("rejects oversized repository instructions before downloading file content", async () => {
    let contentRequests = 0;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "AGENTS.md",
          mode: "100644",
          type: "blob",
          sha: "2".repeat(40),
          size: 65_537,
        }]);
      }
      if (url.pathname.includes("/contents/")) contentRequests += 1;
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      let failure: unknown;
      try {
        await gateway.readBaseRevisionInstruction({
          repositoryId: "10",
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
        } as never, {
          baseRevision: "a".repeat(40),
        } as never, "AGENTS.md", 65_536);
      } catch (error) {
        failure = error;
      }
      expect((failure as Error).message).to.include("configured limit");
      expect(contentRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
  });

  it("returns no repository instruction only when the immutable tree path is absent", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) return githubTreeResponse([]);
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      expect(await gateway.readBaseRevisionInstruction({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        baseRevision: "a".repeat(40),
      } as never, "AGENTS.md", 65_536)).to.be.undefined;
    } finally {
      fetchStub.restore();
    }
  });

  it("propagates GitHub 404 failures that do not prove an immutable path is absent", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      let failure: unknown;
      try {
        await gateway.readBaseRevisionInstruction({
          repositoryId: "10",
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
        } as never, {
          baseRevision: "a".repeat(40),
        } as never, "AGENTS.md", 65_536);
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error & { status?: number }).status).to.equal(404);
    } finally {
      fetchStub.restore();
    }
  });

  it("rejects oversized immutable source before requesting file content", async () => {
    let contentRequests = 0;
    const headSha = "e".repeat(40);
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "src/large.ts",
          mode: "100644",
          type: "blob",
          sha: headSha,
          size: 5_000,
        }]);
      }
      if (url.pathname.includes("/contents/")) contentRequests += 1;
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      let failure: unknown;
      try {
        await gateway.readChangedFile({
          repositoryId: "10",
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
        } as never, {
          headRevision: "a".repeat(40),
          headRepositoryId: "10",
        } as never, {
          path: "src/large.ts",
          status: "added",
          additions: 1,
          deletions: 0,
          changes: 1,
          blobSha: headSha,
        }, { maximumBytes: 1_000 });
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include("remaining configured review limit");
      expect(contentRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
  });

  it("paginates all check runs when recovering an older review generation", async () => {
    const requestedPages: string[] = [];
    let createRequests = 0;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/check-runs") && (init?.method ?? "GET") === "GET") {
        requestedPages.push(url.searchParams.get("page") ?? "1");
        expect(url.searchParams.get("filter")).to.equal("all");
        const page = Number(url.searchParams.get("page") ?? "1");
        const checkRuns = page === 1
          ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1, external_id: `other-${index}` }))
          : [{ id: 501, external_id: "review-target", html_url: "https://github.test/check/501" }];
        return new Response(JSON.stringify({ total_count: 101, check_runs: checkRuns }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname.endsWith("/check-runs")) createRequests += 1;
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const check = await gateway.createOrRecoverCheck({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, { headRevision: "a".repeat(40) } as never, "review-target");
      expect(check).to.deep.equal({ id: "501", url: "https://github.test/check/501" });
      expect(requestedPages).to.deep.equal(["1", "2"]);
      expect(createRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
  });

  it("rejects pull requests beyond GitHub's changed-file enumeration ceiling before calling GitHub", async () => {
    let fetchRequests = 0;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async () => {
      fetchRequests += 1;
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      let failure: unknown;
      try {
        await gateway.listChangedFiles({
          repositoryId: "10",
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
        } as never, {
          pullRequestNumber: 7,
          changedFileCount: 3_001,
        } as never);
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include("more than 3,000");
      expect(fetchRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
  });

  it("rejects changed-file pagination that does not match GitHub's declared count", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async () => new Response(JSON.stringify([
      githubChangedFile("src/only.ts"),
    ]), { status: 200, headers: { "content-type": "application/json" } }));
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      let failure: unknown;
      try {
        await gateway.listChangedFiles({
          repositoryId: "10",
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
        } as never, {
          pullRequestNumber: 7,
          changedFileCount: 2,
        } as never);
      } catch (error) {
        failure = error;
      }
      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include("enumeration is incomplete");
    } finally {
      fetchStub.restore();
    }
  });

  it("accepts complete changed-file pagination only when every declared file is enumerated", async () => {
    const requestedPages: number[] = [];
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (!url.pathname.endsWith("/files")) {
        return githubPullRequestResponse(101);
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      requestedPages.push(page);
      const files = page === 1
        ? Array.from({ length: 100 }, (_, index) => githubChangedFile(`src/file-${index}.ts`))
        : [githubChangedFile("src/file-100.ts")];
      return new Response(JSON.stringify(files), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const files = await gateway.listChangedFiles({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        repositoryId: "10",
        pullRequestNumber: 7,
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        changedFileCount: 101,
      } as never);

      expect(files).to.have.length(101);
      expect(requestedPages).to.deep.equal([1, 2]);
    } finally {
      fetchStub.restore();
    }
  });

  it("stops at page 30 when exactly 3,000 changed files are declared", async function () {
    this.timeout(10_000);
    const requestedPages: number[] = [];
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (!url.pathname.endsWith("/files")) {
        return githubPullRequestResponse(3_000);
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      requestedPages.push(page);
      return new Response(JSON.stringify(Array.from(
        { length: 100 },
        (_, index) => githubChangedFile(`src/file-${(page - 1) * 100 + index}.ts`),
      )), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const files = await gateway.listChangedFiles({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        repositoryId: "10",
        pullRequestNumber: 7,
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        changedFileCount: 3_000,
      } as never);

      expect(files).to.have.length(3_000);
      expect(requestedPages).to.deep.equal(Array.from({ length: 30 }, (_, index) => index + 1));
    } finally {
      fetchStub.restore();
    }
  });

  it("rejects a changed-file listing when the pull-request revision moves", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith("/files")) {
        return new Response(JSON.stringify([githubChangedFile("src/file.ts")]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return githubPullRequestResponse(1, "c".repeat(40));
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      await expectRejected(gateway.listChangedFiles({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        repositoryId: "10",
        pullRequestNumber: 7,
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        changedFileCount: 1,
      } as never), "revisions changed");
    } finally {
      fetchStub.restore();
    }
  });

  it("reads changed-file base evidence from the immutable merge base", async () => {
    const requestedRefs: string[] = [];
    const requestedCommits: string[] = [];
    const requestedTrees: string[] = [];
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const rawUrl = typeof input === "string"
        ? input
        : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl);
      if (url.pathname.includes("/git/commits/")) {
        const revision = url.pathname.split("/").at(-1)!;
        requestedCommits.push(revision);
        return githubCommitResponse(revision === "c".repeat(40) ? "1".repeat(40) : "2".repeat(40));
      }
      if (url.pathname.includes("/git/trees/")) {
        requestedTrees.push(url.pathname.split("/").at(-1)!);
        return githubTreeResponse([{
          path: "src/example.ts",
          mode: "100644",
          type: "blob",
          sha: "d".repeat(40),
        }]);
      }
      const ref = url.searchParams.get("ref") ?? "";
      requestedRefs.push(ref);
      const isHead = ref === "a".repeat(40);
      return new Response(JSON.stringify({
        type: "file",
        encoding: "base64",
        content: Buffer.from(isHead ? "head\n" : "base\n").toString("base64"),
        size: 5,
        name: "example.ts",
        path: "src/example.ts",
        sha: isHead ? "e".repeat(40) : "d".repeat(40),
        url: "https://api.github.test/content",
        git_url: "https://api.github.test/blob",
        html_url: "https://github.test/blob",
        download_url: null,
        _links: { self: "self", git: "git", html: "html" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);
    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        mergeBaseRevision: "c".repeat(40),
        baseRevision: "b".repeat(40),
        headRevision: "a".repeat(40),
        headRepositoryId: "10",
      } as never, {
        path: "src/example.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        blobSha: "e".repeat(40),
      });

      expect(source.baseContent).to.equal("base\n");
      expect(source.headContent).to.equal("head\n");
      expect(requestedRefs).to.have.members(["c".repeat(40), "a".repeat(40)]);
      expect(requestedRefs).to.not.include("b".repeat(40));
      expect(requestedCommits).to.deep.equal(["c".repeat(40)]);
      expect(requestedCommits).to.not.include("b".repeat(40));
      expect(requestedTrees).to.deep.equal(["1".repeat(40)]);
    } finally {
      fetchStub.restore();
    }
  });

  it("excludes a base-revision symlink when the Contents API dereferences its target", async () => {
    const baseSymlinkSha = "d".repeat(40);
    const headSha = "e".repeat(40);
    const targetSha = "f".repeat(40);
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "src/example.ts",
          mode: "120000",
          type: "blob",
          sha: baseSymlinkSha,
        }]);
      }
      if (url.pathname.includes("/contents/") && url.searchParams.get("ref") === "c".repeat(40)) {
        return githubFileResponse("target contents\n", targetSha);
      }
      if (url.pathname.includes("/contents/")) return githubFileResponse("head contents\n", headSha);
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        mergeBaseRevision: "c".repeat(40),
        headRevision: "a".repeat(40),
        headRepositoryId: "10",
      } as never, {
        path: "src/example.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        blobSha: headSha,
      });

      expect(source.exclusionReason).to.equal("symlink");
      expect(source.baseContent).to.be.undefined;
    } finally {
      fetchStub.restore();
    }
  });

  it("validates fork tree mode before accepting a base-repository blob fallback", async () => {
    const headSha = "e".repeat(40);
    let blobRequests = 0;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/contents/")) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "src/link.ts",
          mode: "120000",
          type: "blob",
          sha: headSha,
        }]);
      }
      if (url.pathname.includes(`/git/blobs/${headSha}`)) {
        blobRequests += 1;
        return new Response(JSON.stringify({
          encoding: "base64",
          content: Buffer.from("target.ts").toString("base64"),
          sha: headSha,
          size: 9,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        headRevision: "a".repeat(40),
        headRepositoryId: "11",
        headRepositoryOwner: "fork-owner",
        headRepositoryName: "fork-repo",
      } as never, {
        path: "src/link.ts",
        status: "added",
        additions: 1,
        deletions: 0,
        changes: 1,
        blobSha: headSha,
      });

      expect(source.exclusionReason).to.equal("symlink");
      expect(source.headContent).to.be.undefined;
      expect(blobRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
  });

  it("uses the installation that covers a fork when base-repository objects are unavailable", async function () {
    this.timeout(10_000);
    const tokenRequests: Array<{ installationId: string; repositoryIds?: readonly string[] }> = [];
    const tokenProvider = {
      async createToken(request: { installationId: string; repositoryIds?: readonly string[] }) {
        tokenRequests.push(request);
        return { token: `token-${request.installationId}`, expiresAt: new Date(Date.now() + 60_000) };
      },
    };
    const installationService = {
      requireRepositoryAccess: sinon.stub().resolves({
        providerInstallationId: "fork-installation",
        permissions: { contents: "read" },
      }),
    };
    let forkAuthorization: string | null = null;
    const baseSha = "d".repeat(40);
    const headSha = "e".repeat(40);
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith(`/git/commits/${"a".repeat(40)}`)) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "src/example.ts",
          mode: "100644",
          type: "blob",
          sha: baseSha,
        }]);
      }
      if (url.pathname.includes("/contents/") && url.searchParams.get("ref") === "c".repeat(40)) {
        return githubFileResponse("base\n", baseSha);
      }
      if (url.pathname.includes("/repos/example-owner/gaia-framework/contents/")) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname.includes(`/repos/example-owner/gaia-framework/git/blobs/${headSha}`)) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname.includes("/repos/fork-owner/fork-repo/contents/")) {
        forkAuthorization = new Headers(init?.headers).get("authorization");
        return githubFileResponse("fork head\n", headSha);
      }
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway(
      tokenProvider as never,
      installationService as never,
      profileResolver,
    );

    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "base-installation",
        appProfile: "codeReview",
      } as never, {
        mergeBaseRevision: "c".repeat(40),
        headRevision: "a".repeat(40),
        headRepositoryId: "11",
        headRepositoryOwner: "fork-owner",
        headRepositoryName: "fork-repo",
      } as never, {
        path: "src/example.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        blobSha: headSha,
      });

      expect(source.headContent).to.equal("fork head\n");
      sinon.assert.calledOnceWithExactly(
        installationService.requireRepositoryAccess,
        "codeReview",
        "fork-owner",
        "fork-repo",
      );
      expect(tokenRequests.at(-1)).to.deep.include({
        installationId: "fork-installation",
        repositoryIds: ["11"],
      });
      expect(forkAuthorization).to.equal("token token-fork-installation");
    } finally {
      fetchStub.restore();
    }
  });

  it("fails closed when no installation covers an inaccessible fork head", async function () {
    this.timeout(10_000);
    const tokenRequests: Array<{ installationId: string }> = [];
    const tokenProvider = {
      async createToken(request: { installationId: string }) {
        tokenRequests.push(request);
        return { token: `token-${request.installationId}`, expiresAt: new Date(Date.now() + 60_000) };
      },
    };
    const installationService = {
      requireRepositoryAccess: sinon.stub().rejects(new Error("GitHub App installation is unavailable")),
    };
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith(`/git/commits/${"a".repeat(40)}`)) {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.includes("/git/trees/")) {
        return githubTreeResponse([{
          path: "src/example.ts",
          mode: "100644",
          type: "blob",
          sha: "d".repeat(40),
        }]);
      }
      if (url.searchParams.get("ref") === "c".repeat(40)) return githubFileResponse("base\n", "d".repeat(40));
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway(
      tokenProvider as never,
      installationService as never,
      profileResolver,
    );

    try {
      await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "base-installation",
        appProfile: "codeReview",
      } as never, {
        mergeBaseRevision: "c".repeat(40),
        headRevision: "a".repeat(40),
        headRepositoryId: "11",
        headRepositoryOwner: "fork-owner",
        headRepositoryName: "fork-repo",
      } as never, {
        path: "src/example.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        blobSha: "e".repeat(40),
      });
      expect.fail("Expected inaccessible fork source to be rejected");
    } catch (error) {
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.equal("GitHub App installation is unavailable");
    } finally {
      fetchStub.restore();
    }
    sinon.assert.calledOnce(installationService.requireRepositoryAccess);
    expect(tokenRequests.map(request => request.installationId)).to.deep.equal(["base-installation"]);
  });

  it("excludes a symlink when the Contents API dereferences its target", async () => {
    const symlinkSha = "e".repeat(40);
    const targetSha = "f".repeat(40);
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) {
        return new Response(JSON.stringify({ sha: "a".repeat(40), tree: { sha: "b".repeat(40) } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname.includes("/git/trees/")) {
        return new Response(JSON.stringify({
          sha: "b".repeat(40),
          truncated: false,
          tree: [{ path: "src/current.ts", mode: "120000", type: "blob", sha: symlinkSha }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.pathname.includes("/contents/")) return githubFileResponse("target contents\n", targetSha);
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        mergeBaseRevision: "c".repeat(40),
        headRevision: "a".repeat(40),
        headRepositoryId: "10",
      } as never, {
        path: "src/current.ts",
        status: "added",
        additions: 1,
        deletions: 0,
        changes: 1,
        blobSha: symlinkSha,
      });

      expect(source.exclusionReason).to.equal("symlink");
      expect(source.headContent).to.be.undefined;
    } finally {
      fetchStub.restore();
    }
  });

  it("keeps the Check re-review action within GitHub field limits", () => {
    expect(CODE_REVIEW_REREVIEW_ACTION.label.length).to.be.at.most(20);
    expect(CODE_REVIEW_REREVIEW_ACTION.description.length).to.be.at.most(40);
    expect(CODE_REVIEW_REREVIEW_ACTION.identifier.length).to.be.at.most(20);
  });

  it("discloses eligible coverage and policy exclusions in the published summary", () => {
    const summary = renderCodeReviewSummary(report, [], [], {
      changedFileCount: 4,
      eligibleFileCount: 2,
      reviewedFileCount: 2,
      excludedFileCounts: Object.freeze({ binary: 1, generated: 1 }),
    }, "<!-- marker -->");

    expect(summary).to.include("reviewed 2 of 2 eligible file(s) across 4 changed file(s)");
    expect(summary).to.include("binary: 1");
    expect(summary).to.include("generated: 1");
    expect(summary).to.include(
      "GAIA published 0 inline review comments and retained 0 additional findings in this summary.",
    );
  });

  it("reports the exact inline and retained finding counts below the overview", () => {
    const findings = Array.from({ length: 3 }, (_, index) => ({
      severity: "medium",
      origin: "review",
      title: `Finding ${index}`,
      explanation: "Introduced behavior can fail.",
      confidence: 0.9,
      location: index < 2
        ? { kind: "inline", path: "src/a.ts", side: "RIGHT", line: index + 1 }
        : { kind: "file", path: "src/a.ts" },
      evidence: [],
    })) as never;
    const summary = renderCodeReviewSummary(report, findings, [], {
      changedFileCount: 1,
      eligibleFileCount: 1,
      reviewedFileCount: 1,
      excludedFileCounts: Object.freeze({}),
    }, "<!-- marker -->", 60_000, 1);

    expect(summary).to.match(
      /Updates the review workflow\.\n\nGAIA published 1 inline review comments and retained 2 additional findings in this summary\./,
    );
    expect(summary).to.include("Finding 1");
    expect(summary).to.include("Introduced behavior can fail.");
  });

  it("renders reviewed files adaptively and keeps the complete body bounded", () => {
    const files = Array.from({ length: 21 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      status: "modified",
      additions: 1,
      deletions: 0,
      changes: 1,
      eligible: true,
      reviewedAt: new Date(),
      summary: `Updates file ${index}.`,
    }));
    const summary = renderCodeReviewSummary(report, [], files, {
      changedFileCount: 21,
      eligibleFileCount: 21,
      reviewedFileCount: 21,
      excludedFileCounts: Object.freeze({}),
    }, "<!-- marker -->", 60_000, 50);
    expect(summary).to.include("<details>");
    expect(summary).to.include("src/file-20.ts");
    expect(summary.length).to.be.lessThan(60_001);
  });

  it("keeps a reviewed-file disclosure bounded when no table row fits", () => {
    const coverage = {
      changedFileCount: 1,
      eligibleFileCount: 1,
      reviewedFileCount: 1,
      excludedFileCounts: Object.freeze({}),
    };
    const baseline = renderCodeReviewSummary(report, [], [], coverage, "<!-- marker -->");
    const disclosure = "1 reviewed file description(s) omitted from this GitHub view.";
    const maximumCharacters = baseline.length + 2 + disclosure.length;
    const summary = renderCodeReviewSummary(report, [], [{
      path: "src/a-very-long-file-name.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      changes: 1,
      eligible: true,
      reviewedAt: new Date(),
      summary: "Updates a deliberately long implementation description that cannot fit in the remaining body budget.",
    }], coverage, "<!-- marker -->", maximumCharacters, 50);

    expect(summary).to.include(disclosure);
    expect(summary).not.to.include("| File | Description |");
    expect(summary.length).to.be.at.most(maximumCharacters);
  });

  it("omits the final summary-only finding when required to fit the body limit", () => {
    const summary = renderCodeReviewSummary(report, [{
      severity: "medium",
      origin: "review",
      title: "Oversized detail",
      explanation: "X".repeat(20_000),
      confidence: 0.9,
      location: { kind: "general" },
      evidence: [],
    }] as never, [], {
      changedFileCount: 1,
      eligibleFileCount: 1,
      reviewedFileCount: 1,
      excludedFileCounts: Object.freeze({}),
    }, "<!-- marker -->", 2_000, 50);

    expect(summary).not.to.include("Oversized detail");
    expect(summary).to.include(
      "GAIA published 0 inline review comments and retained 0 additional findings in this summary.",
    );
    expect(summary).to.include("0 additional finding(s) appear only in this summary.");
    expect(summary).to.include(
      "1 additional finding(s) omitted from this summary; validated findings remain in GAIA.",
    );
    expect(summary.length).to.be.at.most(2_000);
  });

  it("renders an apply-ready suggestion with a collision-safe Markdown fence", () => {
    const comment = renderFinding({
      severity: "medium",
      origin: "review",
      title: "Correct the fallback",
      explanation: "The new fallback returns the wrong value.",
      confidence: 0.9,
      location: { kind: "inline", path: "src/a.ts", side: "RIGHT", line: 2 },
      evidence: [{
        path: "src/a.ts",
        revision: "head",
        startLine: 2,
        endLine: 2,
        contentHash: "a".repeat(64),
      }],
      suggestion: { replacement: "return `fixed`; // ```" },
    });
    expect(comment).to.include("````suggestion");
    expect(comment).to.include("return `fixed`; // ```");
  });
});

function githubFileResponse(content: string, sha: string): Response {
  return new Response(JSON.stringify({
    type: "file",
    encoding: "base64",
    content: Buffer.from(content).toString("base64"),
    size: Buffer.byteLength(content),
    name: "example.ts",
    path: "src/example.ts",
    sha,
    url: "https://api.github.test/content",
    git_url: "https://api.github.test/blob",
    html_url: "https://github.test/blob",
    download_url: null,
    _links: { self: "self", git: "git", html: "html" },
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function githubCommitResponse(treeSha: string): Response {
  return new Response(JSON.stringify({ sha: "a".repeat(40), tree: { sha: treeSha } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

it("walks the exact path when GitHub truncates a recursive tree", async () => {
    const headSha = "e".repeat(40);
    const requestedTrees: string[] = [];
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async input => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.includes("/git/commits/")) return githubCommitResponse("1".repeat(40));
      if (url.pathname.endsWith(`/git/trees/${"1".repeat(40)}`) && url.searchParams.has("recursive")) {
        return githubTreeResponse([], true);
      }
      if (url.pathname.includes("/git/trees/")) {
        const treeSha = url.pathname.split("/").at(-1)!;
        requestedTrees.push(treeSha);
        return treeSha === "1".repeat(40)
          ? githubTreeResponse([{ path: "src", mode: "040000", type: "tree", sha: "2".repeat(40) }])
          : githubTreeResponse([{ path: "example.ts", mode: "100644", type: "blob", sha: headSha }]);
      }
      if (url.pathname.includes("/contents/")) return githubFileResponse("head contents\n", headSha);
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const source = await gateway.readChangedFile({
        repositoryId: "10",
        owner: "example-owner",
        name: "gaia-framework",
        installationId: "20",
        appProfile: "codeReview",
      } as never, {
        headRevision: "a".repeat(40),
        headRepositoryId: "10",
      } as never, {
        path: "src/example.ts",
        status: "added",
        additions: 1,
        deletions: 0,
        changes: 1,
        blobSha: headSha,
      }, { maximumBytes: 1_000 });

      expect(source.headContent).to.equal("head contents\n");
      expect(requestedTrees).to.deep.equal(["1".repeat(40), "2".repeat(40)]);
    } finally {
      fetchStub.restore();
    }
});

it("recovers a marked review only when it was created by the configured App", async () => {
    const marker = "<!-- gaia-code-review:review-1 -->";
    let createRequests = 0;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/pulls/7/reviews") && method === "GET") {
        return new Response(JSON.stringify([
          {
            id: 1,
            body: marker,
            html_url: "https://github.test/reviews/forged",
            user: { login: "forged-reviewer" },
          },
          {
            id: 2,
            body: marker,
            html_url: "https://github.test/reviews/valid",
            user: { login: "gaia-code-review-agent[bot]" },
          },
        ]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.pathname.endsWith("/pulls/7/reviews") && method === "POST") createRequests += 1;
      if (url.pathname.endsWith("/check-runs/123") && method === "PATCH") {
        return new Response(JSON.stringify({ id: 123 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ message: "Unexpected request" }), { status: 500 });
    });
    const gateway = new OctokitGitHubCodeReviewGateway({
      async createToken() { return { token: "installation-token", expiresAt: new Date(Date.now() + 60_000) }; },
    }, {} as never, profileResolver);

    try {
      const result = await gateway.publishReview({
        settings: {
          owner: "example-owner",
          name: "gaia-framework",
          installationId: "20",
          appProfile: "codeReview",
          policy: {
            mode: "advisory",
            limits: { maximumInlineComments: 50, maximumReviewBodyCharacters: 60_000 },
          },
        } as never,
        snapshot: { pullRequestNumber: 7, headRevision: "a".repeat(40) } as never,
        reviewId: "review-1",
        findings: [],
        report,
        files: [],
        coverage: {
          changedFileCount: 0,
          eligibleFileCount: 0,
          reviewedFileCount: 0,
          excludedFileCounts: {},
        },
        checkRunId: "123",
        dryRun: false,
      });

      expect(result.reviewUrl).to.equal("https://github.test/reviews/valid");
      expect(createRequests).to.equal(0);
    } finally {
      fetchStub.restore();
    }
});

function githubTreeResponse(
  tree: readonly { path: string; mode: string; type: string; sha: string; size?: number }[],
  truncated = false,
): Response {
  return new Response(JSON.stringify({
    sha: "1".repeat(40),
    truncated,
    tree: tree.map(entry => ({ size: 5, ...entry })),
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function githubChangedFile(path: string) {
  return {
    sha: "e".repeat(40),
    filename: path,
    status: "modified",
    additions: 1,
    deletions: 1,
    changes: 2,
    blob_url: "https://github.test/blob",
    raw_url: "https://github.test/raw",
    contents_url: "https://api.github.test/contents",
    patch: "@@ -1 +1 @@\n-old\n+new",
  };
}

function githubPullRequestResponse(changedFileCount: number, headRevision = "b".repeat(40)): Response {
  return new Response(JSON.stringify({
    changed_files: changedFileCount,
    base: {
      sha: "a".repeat(40),
      repo: { id: 10 },
    },
    head: {
      sha: headRevision,
    },
  }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  expect(failure).to.be.instanceOf(Error);
  expect((failure as Error).message).to.include(message);
}
