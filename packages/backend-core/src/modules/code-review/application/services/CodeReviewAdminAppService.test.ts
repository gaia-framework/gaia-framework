import { expect } from "chai";
import sinon from "sinon";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { CodeReviewServiceUserAuthority } from "../ports/CodeReviewServiceUserAuthority.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import { CodeReviewAdminAppService } from "./CodeReviewAdminAppService.js";

describe("CodeReviewAdminAppService", () => {
  it("does not settle a created rerun Check when publication ownership cleanup fails", async () => {
    const previous = review("review-1", 1);
    const rerun = review("review-2", 2);
    let completedCheck: { checkRunId: string; conclusion: string } | undefined;
    const repository = {
      async get() { return previous; },
      async getRepositorySettings() { return settings(); },
      async createOrRecover() { return rerun; },
      async claimPublication() { return { status: "claimed" as const, leaseToken: "publication-lease" }; },
      async setCheckRun() { throw new Error("database acknowledgement failed"); },
      async completePublication() { throw new Error("publication cleanup failed"); },
      async fail() { throw new Error("review cleanup failed"); },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() { return snapshot(); },
      async createOrRecoverCheck() { return { id: "check-2" }; },
      async completeCheck(input: { checkRunId: string; conclusion: string }) { completedCheck = input; },
    } as unknown as GitHubCodeReviewGateway;
    const service = new CodeReviewAdminAppService(
      repository,
      {
        isEnabled: () => true,
        worker: () => ({ leaseDurationMs: 60_000 }),
      } as unknown as CodeReviewRuntimeConfig,
      { async isActiveServiceUser() { return true; } } as CodeReviewServiceUserAuthority,
      {
        async requireActive() {
          return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
        },
      } as unknown as CodeReviewGitHubInstallationService,
      github,
      { contentHash: "c".repeat(64) } as CodeReviewPromptBundle,
    );

    let failure: unknown;
    try {
      await service.rerun(previous.id);
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(error => (error as Error).message)).to.include.members([
      "database acknowledgement failed",
      "publication cleanup failed",
    ]);
    expect(completedCheck).to.be.undefined;
  });

  it("normalizes non-finite and fractional review limits", async () => {
    const received: number[] = [];
    const service = createService({
      async list(limit: number) {
        received.push(limit);
        return [];
      },
    } as unknown as CodeReviewRepository, {}, {}, {});

    await service.listReviews(Number.NaN);
    await service.listReviews(12.9);
    await service.listReviews(Number.POSITIVE_INFINITY);

    expect(received).to.deep.equal([50, 12, 50]);
  });

  it("allows an existing repository to be disabled without stale external dependencies", async () => {
    let saved: CodeReviewRepositorySettings | undefined;
    const existing = settings();
    const repository = {
      async getRepositorySettings() { return existing; },
      async saveRepositorySettings(value: CodeReviewRepositorySettings) { saved = value; },
    } as unknown as CodeReviewRepository;
    const serviceUsers = { isActiveServiceUser: () => { throw new Error("must not query users"); } };
    const installations = { requireActive: () => { throw new Error("must not query GitHub installations"); } };
    const github = { listAccessibleRepositories: () => { throw new Error("must not query GitHub"); } };
    const service = createService(repository, serviceUsers, installations, github);

    await service.saveRepository({
      repositoryId: "10",
      owner: "stale-owner",
      name: "stale-name",
      installationId: "999",
      enabled: false,
      executionServiceUserId: "deleted-service-user",
    }, "admin");

    expect(saved?.enabled).to.equal(false);
    expect(saved?.policy).to.equal(existing.policy);
  });

  it("preserves an existing repository policy when re-enabling without a replacement", async () => {
    let saved: CodeReviewRepositorySettings | undefined;
    const existing = {
      ...settings(),
      enabled: false,
      policy: {
        ...settings().policy,
        mode: "blocking" as const,
        model: "azure/gpt-5.6-sol",
      },
    };
    const repository = {
      async getRepositorySettings() { return existing; },
      async saveRepositorySettings(value: CodeReviewRepositorySettings) { saved = value; },
    } as unknown as CodeReviewRepository;
    const service = createService(
      repository,
      { async isActiveServiceUser() { return true; } },
      {
        async requireActive() {
          return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
        },
      } as unknown as CodeReviewGitHubInstallationService,
      {
        async listAccessibleRepositories() {
          return [{ repositoryId: "10", owner: "gaia-framework", name: "example", private: true }];
        },
      },
    );

    await service.saveRepository({
      repositoryId: "10",
      owner: "gaia-framework",
      name: "example",
      installationId: "20",
      enabled: true,
      executionServiceUserId: "service",
    }, "admin");

    expect(saved?.enabled).to.equal(true);
    expect(saved?.policy).to.equal(existing.policy);
  });

  it("rejects reruns when the configured service user is no longer active", async () => {
    const github = {
      async getPullRequest() { throw new Error("must not query GitHub"); },
    };
    const service = createService(
      {
        async get() { return review("review-1", 1); },
        async getRepositorySettings() { return settings(); },
      } as unknown as CodeReviewRepository,
      { async isActiveServiceUser() { return false; } },
      { async requireActive() { throw new Error("must not query installations"); } },
      github,
    );

    let failure: unknown;
    try {
      await service.rerun("review-1");
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("Code review requires an active service user");
  });

  it("keeps cancellation recoverable when settings required for Check cleanup are unavailable", async () => {
    const claimCancellation = sinon.stub();
    const completeCancellation = sinon.stub();
    const service = createService({
      async get() { return { ...review("review-1", 1), checkRunId: "check-1" }; },
      async getRepositorySettings() { return undefined; },
      claimCancellation,
      completeCancellation,
    } as unknown as CodeReviewRepository, {}, {}, {});

    let failure: unknown;
    try {
      await service.cancel("review-1");
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.include("restore the binding");
    sinon.assert.notCalled(claimCancellation);
    sinon.assert.notCalled(completeCancellation);
  });

  it("can finalize cancellation without settings when no remote Check exists", async () => {
    const service = createService({
      async get() { return review("review-1", 1); },
      async getRepositorySettings() { return undefined; },
      async claimCancellation() { return true; },
      async completeCancellation() { return false; },
    } as unknown as CodeReviewRepository, {}, {}, {});

    expect(await service.cancel("review-1")).to.equal(false);
  });
});

function createService(
  repository: CodeReviewRepository,
  serviceUsers: Partial<CodeReviewServiceUserAuthority>,
  installations: Partial<CodeReviewGitHubInstallationService>,
  github: Partial<GitHubCodeReviewGateway>,
): CodeReviewAdminAppService {
  return new CodeReviewAdminAppService(
    repository,
    {
      isEnabled: () => true,
      appProfile: () => "codeReview",
      worker: () => ({ leaseDurationMs: 60_000 }),
    } as unknown as CodeReviewRuntimeConfig,
    serviceUsers as CodeReviewServiceUserAuthority,
    installations as CodeReviewGitHubInstallationService,
    github as GitHubCodeReviewGateway,
    { contentHash: "c".repeat(64) } as CodeReviewPromptBundle,
  );
}

function review(id: string, reviewGeneration: number): CodeReview {
  return Object.freeze({
    id,
    provider: "github",
    repositoryId: "10",
    pullRequestNumber: 6,
    revision: { baseRevision: "base", headRevision: "head", mergeBaseRevision: "merge-base" },
    effectivePolicyHash: "a".repeat(64),
    reviewGeneration,
    status: "queued",
    coverageStatus: "partial",
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    createdAt: new Date("2026-07-20T00:00:00Z"),
    updatedAt: new Date("2026-07-20T00:00:00Z"),
  });
}

function settings(): CodeReviewRepositorySettings {
  return {
    repositoryId: "10",
    owner: "gaia-framework",
    name: "example",
    installationId: "20",
    appProfile: "codeReview",
    enabled: true,
    executionServiceUserId: "service",
    policy: {
      version: 2,
      mode: "advisory",
      model: "openai/gpt-5.6-terra",
      evidenceMode: "refetch",
      verifier: "required-for-blocking",
      limits: {
        maximumChangedFiles: 500,
        maximumFileBytes: 1_048_576,
        maximumFetchedSourceBytes: 52_428_800,
        maximumChangedLines: 100_000,
        maximumEvidenceTokensPerWorkUnit: 32_000,
        maximumFilesPerWorkUnit: 20,
        maximumAgentAttempts: 2,
        maximumAgentOutputTokens: 8_192,
        maximumFindings: 100,
        maximumInlineComments: 50,
        maximumRepositoryInstructionBytes: 65_536,
        maximumRepositoryInstructionTotalBytes: 262_144,
        maximumRepositoryInstructionDepth: 32,
        maximumRepositoryInstructionCandidates: 512,
        maximumReportInputTokens: 24_000,
        maximumReviewBodyCharacters: 60_000,
        maximumSuggestionLines: 20,
        maximumSuggestionBytes: 8_192,
      },
      generatedPathPatterns: [],
    },
  };
}

function snapshot() {
  return {
    repositoryId: "10",
    repositoryOwner: "gaia-framework",
    repositoryName: "example",
    headRepositoryId: "10",
    headRepositoryOwner: "gaia-framework",
    headRepositoryName: "example",
    pullRequestNumber: 6,
    state: "open" as const,
    draft: false,
    baseRevision: "base",
    headRevision: "head",
    mergeBaseRevision: "merge-base",
    title: "Review",
    body: "",
  };
}
