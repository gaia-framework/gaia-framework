import { expect } from "chai";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import {
  CodeReviewCheckRerunRejectedError,
  RerunCodeReviewFromCheckAppService,
} from "./RerunCodeReviewFromCheckAppService.js";

describe("RerunCodeReviewFromCheckAppService", () => {
  it("rejects Check reruns while code review is globally disabled", async () => {
    await expectRejected(createService({} as CodeReviewRepository, "open", {}, false).rerun(input()));
  });

  it("binds a signed Check event to canonical state and creates one current-revision rerun", async () => {
    let received: Record<string, unknown> | undefined;
    const source = review({ checkRunId: "900" });
    const target = review({ id: "review-2", reviewGeneration: 2, checkRunId: "901" });
    const repository = {
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings(); },
      async createOrRecoverCheckRerun(input: Record<string, unknown>) {
        received = input;
        return target;
      },
    } as unknown as CodeReviewRepository;
    const service = createService(repository);

    expect(await service.rerun(input())).to.equal(target);
    expect(received).to.deep.include({
      sourceReviewId: source.id,
      pullRequestNumber: 6,
      headRevision: "a".repeat(40),
      eventAction: "requested_action",
    });
    expect(received?.deliveryIdHash).to.match(/^[a-f0-9]{64}$/);
  });

  it("uses the current canonical revisions and policy when the source Check is stale", async () => {
    let received: Record<string, unknown> | undefined;
    const source = review({ checkRunId: "900" });
    const target = review({
      id: "review-2",
      reviewGeneration: 1,
      checkRunId: "901",
      revision: {
        baseRevision: "1".repeat(40),
        headRevision: "2".repeat(40),
        mergeBaseRevision: "3".repeat(40),
      },
    });
    const repository = {
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings(); },
      async createOrRecoverCheckRerun(input: Record<string, unknown>) {
        received = input;
        return target;
      },
    } as unknown as CodeReviewRepository;

    const result = await createService(repository, "open", target.revision).rerun(input());

    expect(result).to.equal(target);
    expect(received).to.deep.include({
      sourceReviewId: source.id,
      baseRevision: "1".repeat(40),
      headRevision: "2".repeat(40),
      mergeBaseRevision: "3".repeat(40),
      rerun: true,
    });
    expect(received?.policyHash).to.match(/^[a-f0-9]{64}$/);
    expect(received?.policyHash).not.to.equal(source.effectivePolicyHash);
  });

  it("does not complete a remote Check when publication ownership cleanup fails", async () => {
    const source = review({ checkRunId: "900" });
    const target = review({ id: "review-2", reviewGeneration: 2, status: "queued", checkRunId: undefined });
    let completedCheck: Record<string, unknown> | undefined;
    let reviewFailed = false;
    const repository = {
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings(); },
      async createOrRecoverCheckRerun() { return target; },
      async claimPublication() { return { status: "claimed" as const, leaseToken: "publication-lease" }; },
      async setCheckRun() { throw new Error("database unavailable"); },
      async completePublication() { throw new Error("publication cleanup unavailable"); },
      async fail() { reviewFailed = true; },
    } as unknown as CodeReviewRepository;
    const service = createService(repository, "open", {}, true, {
      async createOrRecoverCheck() { return { id: "901", url: "https://github.test/check/901" }; },
      async completeCheck(request: Record<string, unknown>) { completedCheck = request; },
    });

    let thrown: unknown;
    try {
      await service.rerun(input());
      expect.fail("Expected durable enqueue failure");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).to.be.instanceOf(AggregateError);
    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.include.members([
      "database unavailable",
      "publication cleanup unavailable",
    ]);
    expect(reviewFailed).to.equal(false);
    expect(completedCheck).to.be.undefined;
  });

  it("rejects a foreign Check, repository, installation, revision, or closed pull request", async () => {
    const source = review({ checkRunId: "900" });
    for (const invalid of [
      input({ sourceReviewId: "other" }),
      input({ repositoryId: "other" }),
      input({ sourceHeadRevision: "0".repeat(40) }),
    ]) {
      await expectRejected(createService({
        async getByCheckRunId() { return source; },
      } as unknown as CodeReviewRepository).rerun(invalid));
    }
    await expectRejected(createService({
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings({ installationId: "other" }); },
    } as unknown as CodeReviewRepository).rerun(input()));
    await expectRejected(createService({
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings(); },
    } as unknown as CodeReviewRepository, "closed").rerun(input()));
    await expectRejected(createService({
      async getByCheckRunId() { return source; },
      async getRepositorySettings() { return settings(); },
    } as unknown as CodeReviewRepository).rerun(input({ sourceHeadRevision: "0".repeat(40) })));
    await expectRejected(createService({
      async getByCheckRunId() { return review({ checkRunId: "900", status: "reviewing" }); },
    } as unknown as CodeReviewRepository).rerun(input()));
  });
});

function createService(
  repository: CodeReviewRepository,
  state: "open" | "closed" = "open",
  revisionOverrides: Partial<{
    baseRevision: string;
    headRevision: string;
    mergeBaseRevision: string;
  }> = {},
  enabled = true,
  gatewayOverrides: Partial<GitHubCodeReviewGateway> = {},
) {
  const github = {
    async getPullRequest() {
      return {
        state,
        draft: false,
        baseRevision: "b".repeat(40),
        headRevision: "a".repeat(40),
        mergeBaseRevision: "c".repeat(40),
        ...revisionOverrides,
      };
    },
    ...gatewayOverrides,
  } as unknown as GitHubCodeReviewGateway;
  const installations = {
    async requireActive() {
      return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
    },
  } as unknown as CodeReviewGitHubInstallationService;
  const prompts = { contentHash: "c".repeat(64) } as CodeReviewPromptBundle;
  const runtime = {
    isEnabled: () => enabled,
    worker: () => ({ leaseDurationMs: 60_000 }),
  } as unknown as CodeReviewRuntimeConfig;
  return new RerunCodeReviewFromCheckAppService(repository, github, runtime, installations, prompts);
}

function input(overrides: Partial<Parameters<RerunCodeReviewFromCheckAppService["rerun"]>[0]> = {}) {
  return Object.freeze({
    deliveryId: "delivery-1",
    eventAction: "requested_action" as const,
    sourceReviewId: "review-1",
    checkRunId: "900",
    repositoryId: "10",
    repositoryName: "example-owner/gaia-framework",
    installationId: "20",
    sourceHeadRevision: "a".repeat(40),
    ...overrides,
  });
}

function review(overrides: Partial<CodeReview> = {}): CodeReview {
  return Object.freeze({
    id: "review-1",
    provider: "github",
    repositoryId: "10",
    pullRequestNumber: 6,
    revision: {
      baseRevision: "b".repeat(40),
      headRevision: "a".repeat(40),
      mergeBaseRevision: "c".repeat(40),
    },
    effectivePolicyHash: "d".repeat(64),
    reviewGeneration: 1,
    status: "completed",
    coverageStatus: "complete",
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    createdAt: new Date("2026-07-20T00:00:00Z"),
    updatedAt: new Date("2026-07-20T00:00:00Z"),
    ...overrides,
  });
}

function settings(overrides: Record<string, unknown> = {}) {
  return {
    repositoryId: "10",
    owner: "example-owner",
    name: "gaia-framework",
    installationId: "20",
    appProfile: "codeReview",
    enabled: true,
    executionServiceUserId: "service",
    policy: {
      version: 1,
      mode: "advisory",
      model: "openai/gpt-5.6-terra",
      evidenceMode: "refetch",
      verifier: "required-for-blocking",
      limits: {},
      generatedPathPatterns: [],
    },
    ...overrides,
  } as unknown as Awaited<ReturnType<CodeReviewRepository["getRepositorySettings"]>>;
}

async function expectRejected(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
    expect.fail("Expected rerun rejection");
  } catch (error) {
    expect(error).to.be.instanceOf(CodeReviewCheckRerunRejectedError);
  }
}
