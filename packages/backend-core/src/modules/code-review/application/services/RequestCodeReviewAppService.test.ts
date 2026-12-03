import { expect } from "chai";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import {
  computeEffectiveCodeReviewPolicyHash,
  type CodeReviewPolicy,
} from "../../domain/models/CodeReviewPolicy.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import type { VerifiedGitHubActionsIdentity } from "../ports/GitHubActionsOidcVerifier.js";
import { RequestCodeReviewAppService } from "./RequestCodeReviewAppService.js";

describe("RequestCodeReviewAppService", () => {
  it("creates review identity from repository policy and bundled prompt hash", async () => {
    const policy = createPolicy();
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "c".repeat(64),
    });
    let receivedPolicyHash = "";
    const review = createReview();
    const repository = {
      async getRepositorySettings() {
        return {
          repositoryId: "10",
          owner: "gaia-framework",
          name: "example",
          installationId: "20",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        };
      },
      async createOrRecoverFromTrigger(input: { policyHash: string }) {
        receivedPolicyHash = input.policyHash;
        return review;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() {
        return {
          repositoryId: "10",
          repositoryOwner: "gaia-framework",
          repositoryName: "example",
          headRepositoryId: "10",
          headRepositoryOwner: "gaia-framework",
          headRepositoryName: "example",
          pullRequestNumber: 6,
          authorLogin: "human",
          state: "open" as const,
          draft: false,
          baseRevision: "base",
          headRevision: "head",
          mergeBaseRevision: "merge-base",
          title: "Update example",
          body: "",
        };
      },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = { isEnabled: () => true } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return {
          permissions: {
            metadata: "read",
            contents: "read",
            pull_requests: "write",
            checks: "write",
          },
        };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(
      repository,
      github,
      runtime,
      installations,
      prompts,
    );

    const result = await service.request({
      identity: {
        jti: "jti",
        subject: "repo:gaia-framework/example:pull_request",
        repositoryId: "10",
        repositoryOwnerId: "30",
        repository: "gaia-framework/example",
        repositoryOwner: "gaia-framework",
        eventName: "pull_request_target",
        workflowRunId: "40",
        workflowRunAttempt: 1,
        jobWorkflowRef: "gaia-framework/action/.github/workflows/review.yml@sha",
        jobWorkflowSha: "d".repeat(40),
        expiresAt: new Date("2026-07-20T01:00:00.000Z"),
      },
      pullRequestNumber: 6,
      eventAction: "opened",
    });

    expect(result.accepted).to.equal(true);
    expect(receivedPolicyHash).to.equal(computeEffectiveCodeReviewPolicyHash(
      policy,
      prompts.contentHash,
      "service",
    ));
    expect(receivedPolicyHash).to.not.equal(review.effectivePolicyHash);
  });

  it("does not fail an active review after losing only the Check publication claim", async () => {
    const policy = createPolicy();
    let failed = false;
    const review = Object.freeze({ ...createReview(), checkRunId: undefined });
    const repository = {
      async getRepositorySettings() { return repositorySettings(policy); },
      async createOrRecoverFromTrigger() { return review; },
      async claimPublication() { return { status: "claimed" as const, leaseToken: "publication-lease" }; },
      async setCheckRun() {},
      async completePublication() { return false; },
      async fail() { failed = true; },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() { return pullRequestSnapshot(); },
      async createOrRecoverCheck() { return { id: "check-2", url: "https://github.test/check/2" }; },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = {
      isEnabled: () => true,
      worker: () => ({ leaseDurationMs: 60_000 }),
      failAfterCheckCreation: () => false,
    } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(repository, github, runtime, installations, {
      contentHash: "c".repeat(64),
    } as CodeReviewPromptBundle);

    const result = await service.request({
      identity: identity(),
      pullRequestNumber: 6,
      eventAction: "opened",
    });

    expect(result.accepted).to.equal(true);
    expect(result.review?.checkRunId).to.equal("check-2");
    expect(failed).to.equal(false);
  });

  it("does not complete a known remote Check when publication ownership cleanup fails", async () => {
    const policy = createPolicy();
    let completedCheck: { checkRunId: string; conclusion: string } | undefined;
    let reviewFailed = false;
    const repository = {
      async getRepositorySettings() { return repositorySettings(policy); },
      async createOrRecoverFromTrigger() { return Object.freeze({ ...createReview(), checkRunId: undefined }); },
      async claimPublication() { return { status: "claimed" as const, leaseToken: "publication-lease" }; },
      async completePublication() { throw new Error("publication cleanup unavailable"); },
      async fail() { reviewFailed = true; },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() { return pullRequestSnapshot(); },
      async createOrRecoverCheck() { return { id: "check-3", url: "https://github.test/check/3" }; },
      async completeCheck(input: { checkRunId: string; conclusion: string }) { completedCheck = input; },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = {
      isEnabled: () => true,
      worker: () => ({ leaseDurationMs: 60_000 }),
      failAfterCheckCreation: () => true,
    } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(repository, github, runtime, installations, {
      contentHash: "c".repeat(64),
    } as CodeReviewPromptBundle);

    let thrown: unknown;
    try {
      await service.request({
        identity: identity(),
        pullRequestNumber: 6,
        eventAction: "opened",
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).to.be.instanceOf(AggregateError);
    expect((thrown as AggregateError).errors.map(error => (error as Error).message)).to.include.members([
      "Injected code-review check acknowledgement failure",
      "publication cleanup unavailable",
    ]);
    expect(reviewFailed).to.equal(false);
    expect(completedCheck).to.be.undefined;
  });

  it("claims cancellation before settling active Checks for a closed pull request", async () => {
    const policy = createPolicy();
    const order: string[] = [];
    const repository = {
      async getRepositorySettings() { return repositorySettings(policy); },
      async listActive() { return [createReview()]; },
      async claimCancellation() {
        order.push("database-claim");
        return true;
      },
      async completeCancellation() {
        order.push("database-finalize");
        return true;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() { return { ...pullRequestSnapshot(), state: "closed" as const }; },
      async cancelCheck() { order.push("github"); },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = { isEnabled: () => true } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(repository, github, runtime, installations, {
      contentHash: "c".repeat(64),
    } as CodeReviewPromptBundle);

    const result = await service.request({
      identity: identity(),
      pullRequestNumber: 6,
      eventAction: "closed",
    });

    expect(result).to.deep.equal({ accepted: false, reason: "closed" });
    expect(order).to.deep.equal(["database-claim", "github", "database-finalize"]);
  });

  it("declines automatic Dependabot reviews after cancelling existing active work", async () => {
    const policy = createPolicy();
    const order: string[] = [];
    const repository = {
      async getRepositorySettings() { return repositorySettings(policy); },
      async listActive() { return [createReview()]; },
      async claimCancellation() {
        order.push("database-claim");
        return true;
      },
      async completeCancellation() {
        order.push("database-finalize");
        return true;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() {
        return { ...pullRequestSnapshot(), authorLogin: "dependabot[bot]" };
      },
      async cancelCheck() { order.push("github"); },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = { isEnabled: () => true } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(repository, github, runtime, installations, {
      contentHash: "c".repeat(64),
    } as CodeReviewPromptBundle);

    const result = await service.request({
      identity: identity(),
      pullRequestNumber: 6,
      eventAction: "synchronize",
    });

    expect(result).to.deep.equal({ accepted: false, reason: "automated_actor_excluded" });
    expect(order).to.deep.equal(["database-claim", "github", "database-finalize"]);
  });

  it("allows an intentional manual review for a Dependabot pull request", async () => {
    const policy = createPolicy();
    const review = createReview();
    let created = false;
    const repository = {
      async getRepositorySettings() { return repositorySettings(policy); },
      async createOrRecoverFromTrigger() {
        created = true;
        return review;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() {
        return { ...pullRequestSnapshot(), authorLogin: "dependabot[bot]" };
      },
    } as unknown as GitHubCodeReviewGateway;
    const runtime = { isEnabled: () => true } as unknown as CodeReviewRuntimeConfig;
    const installations = {
      async requireActive() {
        return { permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" } };
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const service = new RequestCodeReviewAppService(repository, github, runtime, installations, {
      contentHash: "c".repeat(64),
    } as CodeReviewPromptBundle);

    const result = await service.request({
      identity: identity({ eventName: "workflow_dispatch" }),
      pullRequestNumber: 6,
      eventAction: "manual_rerun",
    });

    expect(result.accepted).to.equal(true);
    expect(created).to.equal(true);
  });
});

function identity(
  overrides: Partial<VerifiedGitHubActionsIdentity> = {},
): VerifiedGitHubActionsIdentity {
  return Object.freeze({ ...baseIdentity(), ...overrides });
}

function baseIdentity(): VerifiedGitHubActionsIdentity {
  return {
    jti: "jti",
    subject: "repo:gaia-framework/example:pull_request",
    repositoryId: "10",
    repositoryOwnerId: "30",
    repository: "gaia-framework/example",
    repositoryOwner: "gaia-framework",
    eventName: "pull_request_target",
    workflowRunId: "40",
    workflowRunAttempt: 1,
    jobWorkflowRef: "gaia-framework/action/.github/workflows/review.yml@sha",
    jobWorkflowSha: "d".repeat(40),
    expiresAt: new Date("2026-07-20T01:00:00.000Z"),
  };
}

function repositorySettings(policy: CodeReviewPolicy) {
  return {
    repositoryId: "10",
    owner: "gaia-framework",
    name: "example",
    installationId: "20",
    appProfile: "codeReview",
    enabled: true,
    executionServiceUserId: "service",
    policy,
  };
}

function pullRequestSnapshot() {
  return {
    repositoryId: "10",
    repositoryOwner: "gaia-framework",
    repositoryName: "example",
    headRepositoryId: "10",
    headRepositoryOwner: "gaia-framework",
    headRepositoryName: "example",
    pullRequestNumber: 6,
    authorLogin: "human",
    state: "open" as const,
    draft: false,
    baseRevision: "base",
    headRevision: "head",
    mergeBaseRevision: "merge-base",
    changedFileCount: 0,
    title: "Update example",
    body: "",
  };
}

function createReview(): CodeReview {
  return Object.freeze({
    id: "review-1",
    provider: "github",
    repositoryId: "10",
    pullRequestNumber: 6,
    revision: { baseRevision: "base", headRevision: "head", mergeBaseRevision: "merge-base" },
    effectivePolicyHash: "e".repeat(64),
    reviewGeneration: 1,
    status: "queued",
    coverageStatus: "complete",
    mode: "advisory",
    model: "openai/gpt-5.6-terra",
    checkRunId: "check-1",
    createdAt: new Date("2026-07-20T00:00:00.000Z"),
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
  });
}

function createPolicy(): CodeReviewPolicy {
  return Object.freeze({
    version: 1,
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
      maximumAgentOutputTokens: 4_000,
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
  });
}
