import { expect } from "chai";
import sinon from "sinon";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import {
  computeEffectiveCodeReviewPolicyHash,
  type CodeReviewPolicy,
} from "../../domain/models/CodeReviewPolicy.js";
import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import {
  CodeReviewAgentOutputError,
  type CodeReviewAgent,
} from "../ports/CodeReviewAgent.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { CodeReviewServiceUserAuthority } from "../ports/CodeReviewServiceUserAuthority.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import {
  isRetryableCodeReviewPublicationError,
  ProcessCodeReviewAppService,
  resolveCodeReviewRetryAt,
  shouldRetainCodeReviewPublicationClaim,
} from "./ProcessCodeReviewAppService.js";
import type { CodeReviewRepositoryInstructionAppService } from "./CodeReviewRepositoryInstructionAppService.js";
import type { CodeReviewReportAppService } from "./CodeReviewReportAppService.js";

describe("ProcessCodeReviewAppService", () => {
  it("rejects queued work before source loading when the effective authority changed", async () => {
    let failedWith: string | undefined;
    let githubRead = false;
    let installationRead = false;
    const policy = createPolicy();
    const repository = {
      async getRepositorySettings() {
        return {
          repositoryId: "1",
          owner: "gaia-framework",
          name: "example",
          installationId: "2",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        };
      },
      async fail(_reviewId: string, _leaseToken: string | undefined, errorCode: string) {
        failedWith = errorCode;
        return true;
      },
    } as unknown as CodeReviewRepository;
    const github = {
      async getPullRequest() {
        githubRead = true;
        throw new Error("must not load GitHub source");
      },
    } as unknown as GitHubCodeReviewGateway;
    const installations = {
      async requireActive() {
        installationRead = true;
        throw new Error("must not resolve an installation");
      },
    } as unknown as CodeReviewGitHubInstallationService;
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const service = new ProcessCodeReviewAppService(
      repository,
      github,
      {} as CodeReviewAgent,
      {} as CodeReviewRuntimeConfig,
      {} as CodeReviewRepositoryInstructionAppService,
      {} as CodeReviewReportAppService,
      installations,
      activeServiceUsers(),
      prompts,
    );
    const review: CodeReview = Object.freeze({
      id: "review-1",
      provider: "github",
      repositoryId: "1",
      pullRequestNumber: 6,
      revision: {
        baseRevision: "base",
        headRevision: "head",
        mergeBaseRevision: "merge-base",
      },
      effectivePolicyHash: computeEffectiveCodeReviewPolicyHash(
        policy,
        prompts.contentHash,
        "previous-service",
      ),
      reviewGeneration: 1,
      status: "queued",
      coverageStatus: "complete",
      mode: "advisory",
      model: policy.model,
      createdAt: new Date("2026-07-20T00:00:00.000Z"),
      updatedAt: new Date("2026-07-20T00:00:00.000Z"),
    });

    let error: unknown;
    try {
      await service.process({
        review,
        leaseToken: "lease",
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.include("policy changed");
    expect(failedWith).to.equal("policy_changed");
    expect(githubRead).to.equal(false);
    expect(installationRead).to.equal(false);
  });

  it("uses bounded exponential delays for durable work-unit retries", () => {
    const now = new Date("2026-07-20T00:00:00.000Z");

    expect(resolveCodeReviewRetryAt(now, 1, 2_000).toISOString())
      .to.equal("2026-07-20T00:00:02.000Z");
    expect(resolveCodeReviewRetryAt(now, 3, 2_000).toISOString())
      .to.equal("2026-07-20T00:00:08.000Z");
    expect(resolveCodeReviewRetryAt(now, 8, 2_000).toISOString())
      .to.equal("2026-07-20T00:01:00.000Z");
  });

  it("retries only transient GitHub publication failures", () => {
    expect(isRetryableCodeReviewPublicationError({ name: "HttpError", status: 429 })).to.equal(true);
    expect(isRetryableCodeReviewPublicationError({ name: "HttpError", status: 503 })).to.equal(true);
    expect(isRetryableCodeReviewPublicationError({ name: "RequestError", code: "ECONNRESET" })).to.equal(true);
    expect(isRetryableCodeReviewPublicationError({ name: "RequestError", status: 401 })).to.equal(false);
    expect(isRetryableCodeReviewPublicationError({ name: "RequestError", status: 422 })).to.equal(false);
    expect(isRetryableCodeReviewPublicationError({
      name: "CodeReviewPublicationUncertainError",
      code: "EGAIA_CODE_REVIEW_PUBLICATION_UNCERTAIN",
    })).to.equal(true);
    expect(isRetryableCodeReviewPublicationError({
      name: "HttpError",
      status: 403,
      response: { headers: { "x-ratelimit-remaining": "0" } },
    })).to.equal(true);
    expect(isRetryableCodeReviewPublicationError({ name: "HttpError", status: 422 })).to.equal(false);
    expect(isRetryableCodeReviewPublicationError(new Error("local validation failed"))).to.equal(false);
    const uncertain = {
      name: "CodeReviewPublicationUncertainError",
      code: "EGAIA_CODE_REVIEW_PUBLICATION_UNCERTAIN",
    };
    expect(shouldRetainCodeReviewPublicationClaim(uncertain, 1, 3)).to.equal(true);
    expect(shouldRetainCodeReviewPublicationClaim(uncertain, 3, 3)).to.equal(false);
    expect(shouldRetainCodeReviewPublicationClaim({ status: 422 }, 1, 3)).to.equal(false);
  });

  it("leaves an interrupted lease recoverable instead of terminally failing the review", async () => {
    let failed = false;
    const policy = createPolicy();
    const repository = {
      async getRepositorySettings() {
        return {
          repositoryId: "1",
          owner: "gaia-framework",
          name: "example",
          installationId: "2",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        };
      },
      async fail() {
        failed = true;
      },
    } as unknown as CodeReviewRepository;
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const service = new ProcessCodeReviewAppService(
      repository,
      {} as GitHubCodeReviewGateway,
      {} as CodeReviewAgent,
      {} as CodeReviewRuntimeConfig,
      {} as CodeReviewRepositoryInstructionAppService,
      {} as CodeReviewReportAppService,
      {} as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      prompts,
    );
    const abort = new AbortController();
    abort.abort(new Error("heartbeat confirmation expired"));

    let error: unknown;
    try {
      await service.process({
        review: createReview(policy, "a".repeat(64)),
        leaseToken: "lease",
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      }, abort.signal);
    } catch (caught) {
      error = caught;
    }

    expect(error).to.be.instanceOf(Error);
    expect(failed).to.equal(false);
  });

  it("defers cancellation when completing the remote Check fails transiently", async () => {
    const policy = createPolicy();
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      status: "cancelling" as const,
      checkRunId: "99",
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves({
        repositoryId: "1",
        owner: "gaia-framework",
        name: "example",
        installationId: "2",
        appProfile: "codeReview",
        enabled: true,
        executionServiceUserId: "service",
        policy,
      }),
      deferReview: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
      fail: sinon.stub().resolves(),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().rejects({ name: "HttpError", status: 503 }),
    } as unknown as GitHubCodeReviewGateway;
    const service = new ProcessCodeReviewAppService(
      repository,
      github,
      {} as CodeReviewAgent,
      {
        worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
      } as unknown as CodeReviewRuntimeConfig,
      {} as CodeReviewRepositoryInstructionAppService,
      {} as CodeReviewReportAppService,
      { requireActive: sinon.stub().resolves({
        status: "active",
        permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" },
      }) } as unknown as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      prompts,
    );

    await service.process({
      review,
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnce(github.cancelCheck as sinon.SinonStub);
    sinon.assert.calledOnce(repository.deferReview as sinon.SinonStub);
    sinon.assert.notCalled(repository.completeCancellation as sinon.SinonStub);
    sinon.assert.notCalled(repository.fail as sinon.SinonStub);
  });

  it("settles cancellation with a cleanup error after transient retries are exhausted", async () => {
    const policy = createPolicy();
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      status: "cancelling" as const,
      checkRunId: "99",
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves({
        repositoryId: "1",
        owner: "gaia-framework",
        name: "example",
        installationId: "2",
        appProfile: "codeReview",
        enabled: true,
        executionServiceUserId: "service",
        policy,
      }),
      deferReview: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
      fail: sinon.stub().resolves(),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().rejects({ name: "HttpError", status: 503 }),
    } as unknown as GitHubCodeReviewGateway;
    const service = new ProcessCodeReviewAppService(
      repository,
      github,
      {} as CodeReviewAgent,
      {
        worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
      } as unknown as CodeReviewRuntimeConfig,
      {} as CodeReviewRepositoryInstructionAppService,
      {} as CodeReviewReportAppService,
      {} as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      prompts,
    );

    await service.process({
      review,
      leaseToken: "review-lease",
      attemptCount: 8,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnceWithExactly(github.cancelCheck as sinon.SinonStub, {
      settings: sinon.match({ repositoryId: "1" }),
      checkRunId: "99",
      reason: "cancelled",
    });
    sinon.assert.calledOnceWithExactly(
      repository.completeCancellation as sinon.SinonStub,
      "review-1",
      "review-lease",
      "cancellation_cleanup_required",
    );
    sinon.assert.notCalled(repository.deferReview as sinon.SinonStub);
  });

  it("settles cancellation immediately after a permanent Check cleanup failure", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      status: "cancelling" as const,
      checkRunId: "99",
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves({
        repositoryId: "1",
        owner: "gaia-framework",
        name: "example",
        installationId: "2",
        appProfile: "codeReview",
        enabled: true,
        executionServiceUserId: "service",
        policy,
      }),
      deferReview: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
      fail: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().rejects({ name: "HttpError", status: 401 }),
    } as unknown as GitHubCodeReviewGateway;

    await createMinimalService(repository, prompts, github).process({
      review,
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnceWithExactly(
      repository.completeCancellation as sinon.SinonStub,
      "review-1",
      "review-lease",
      "cancellation_cleanup_required",
    );
    sinon.assert.notCalled(repository.deferReview as sinon.SinonStub);
  });

  it("does not complete cancellation successfully while Check cleanup settings are unavailable", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      status: "cancelling" as const,
      checkRunId: "99",
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves(undefined),
      deferReview: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
      fail: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, prompts);

    await service.process({
      review,
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnceWithMatch(repository.deferReview as sinon.SinonStub, {
      errorCode: "cancellation_settings_unavailable",
    });
    sinon.assert.notCalled(repository.completeCancellation as sinon.SinonStub);
    sinon.assert.notCalled(repository.fail as sinon.SinonStub);
  });

  it("settles cancellation when settings remain unavailable after bounded retries", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      status: "cancelling" as const,
      checkRunId: "99",
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves(undefined),
      deferReview: sinon.stub().resolves(true),
      completeCancellation: sinon.stub().resolves(true),
      fail: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, prompts);

    await service.process({
      review,
      leaseToken: "review-lease",
      attemptCount: 8,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnceWithExactly(
      repository.completeCancellation as sinon.SinonStub,
      "review-1",
      "review-lease",
      "cancellation_settings_unavailable",
    );
    sinon.assert.notCalled(repository.deferReview as sinon.SinonStub);
  });

  it("propagates cancellation failure when no durable cancellation state exists", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const review = createReview(
      policy,
      computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service"),
    );
    const failure = new Error("cancellation claim unavailable");
    const repository = {
      claimCancellation: sinon.stub().rejects(failure),
      get: sinon.stub().resolves(review),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, prompts);

    let caught: unknown;
    try {
      await (service as any).requireDurableCancellation({} as CodeReviewRepositorySettings, review);
    } catch (error) {
      caught = error;
    }

    expect(caught).to.equal(failure);
  });

  it("accepts remote cancellation failure only after durable cancelling state exists", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const review = {
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      checkRunId: "check-1",
    };
    const repository = {
      claimCancellation: sinon.stub().resolves(true),
      get: sinon.stub().resolves({ ...review, status: "cancelling" }),
    } as unknown as CodeReviewRepository;
    const github = {
      cancelCheck: sinon.stub().rejects(new Error("GitHub unavailable")),
    } as unknown as GitHubCodeReviewGateway;
    const service = createMinimalService(repository, prompts, github);

    await (service as any).requireDurableCancellation(
      {} as CodeReviewRepositorySettings,
      review,
    );

    sinon.assert.calledOnce(repository.get as sinon.SinonStub);
  });

  it("defers transient review-context failures without marking the review failed", async () => {
    const policy = createPolicy();
    const prompts = promptBundle();
    const repository = {
      getRepositorySettings: sinon.stub().rejects({
        name: "RequestError",
        code: "ECONNRESET",
      }),
      deferReview: sinon.stub().resolves(true),
      fail: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, prompts);

    await service.process({
      review: createReview(
        policy,
        computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service"),
      ),
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnceWithMatch(repository.deferReview as sinon.SinonStub, {
      errorCode: "processing_retry_scheduled",
    });
    sinon.assert.notCalled(repository.fail as sinon.SinonStub);
  });

  it("defers a lost review-publication acknowledgement without abandoning the remote review", async () => {
    const policy = createPolicy();
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      checkRunId: "99",
    });
    const settings = {
      repositoryId: "1",
      owner: "gaia-framework",
      name: "example",
      installationId: "2",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "service",
      policy,
    };
    const currentSettings = { ...settings };
    const repository = {
      getRepositorySettings: sinon.stub()
        .onFirstCall().resolves(settings)
        .onSecondCall().resolves(currentSettings)
        .onThirdCall().resolves(currentSettings),
      transition: sinon.stub().resolves(true),
      replaceSourceManifest: sinon.stub().resolves(),
      createWorkUnits: sinon.stub().resolves(),
      listWorkUnits: sinon.stub().resolves([]),
      listFindings: sinon.stub().resolves([]),
      listFiles: sinon.stub().resolves([]),
      claimPublication: sinon.stub().resolves({ status: "claimed", leaseToken: "publication-lease" }),
      confirmReviewPublicationAuthority: sinon.stub().resolves(true),
      completePublication: sinon.stub().resolves(false),
      deferReview: sinon.stub().resolves(true),
      abandonPublication: sinon.stub().resolves(),
      complete: sinon.stub().resolves(true),
      fail: sinon.stub().resolves(),
    } as unknown as CodeReviewRepository;
    const snapshot = {
      state: "open",
      draft: false,
      title: "Review recovery",
      body: "",
      baseRevision: "base",
      headRevision: "head",
      mergeBaseRevision: "merge-base",
    };
    const github = {
      getPullRequest: sinon.stub().resolves(snapshot),
      listChangedFiles: sinon.stub().resolves([]),
      publishReview: sinon.stub().resolves({ reviewUrl: "https://github.test/review/1" }),
      completeCheck: sinon.stub().resolves(),
    } as unknown as GitHubCodeReviewGateway;
    const runtime = {
      worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
      isPublicationDryRun: () => false,
      failAfterReviewCreation: () => false,
    } as unknown as CodeReviewRuntimeConfig;
    const reportService = {
      resolve: sinon.stub().resolves({ overview: "Overview", changes: ["Change"], version: 1 }),
    } as unknown as CodeReviewReportAppService;
    const service = new ProcessCodeReviewAppService(
      repository,
      github,
      { estimateReviewInputTokens: () => 0 } as unknown as CodeReviewAgent,
      runtime,
      { attach: async (input: { files: readonly unknown[]; manifest: readonly unknown[] }) => ({
        evidenceFiles: input.files,
        manifest: input.manifest,
      }) } as unknown as CodeReviewRepositoryInstructionAppService,
      reportService,
      { requireActive: sinon.stub().resolves({
        status: "active",
        permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" },
      }) } as unknown as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      prompts,
    );

    await service.process({
      review,
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.calledOnce(repository.deferReview as sinon.SinonStub);
    sinon.assert.notCalled(repository.abandonPublication as sinon.SinonStub);
    sinon.assert.notCalled(repository.complete as sinon.SinonStub);
    sinon.assert.notCalled(repository.fail as sinon.SinonStub);
    sinon.assert.calledOnce(github.publishReview as sinon.SinonStub);
    sinon.assert.calledWithMatch(reportService.resolve as sinon.SinonStub, {
      serviceUserId: "service",
      reviewLeaseToken: "review-lease",
    });
  });

  it("rejects a revision change that occurs while the report is generated", async () => {
    const policy = createPolicy();
    const prompts: CodeReviewPromptBundle = Object.freeze({
      reviewInstructions: "review",
      verificationInstructions: "verify",
      reportInstructions: "report",
      contentHash: "b".repeat(64),
    });
    const review = Object.freeze({
      ...createReview(policy, computeEffectiveCodeReviewPolicyHash(policy, prompts.contentHash, "service")),
      checkRunId: "99",
    });
    const settings = {
      repositoryId: "1",
      owner: "gaia-framework",
      name: "example",
      installationId: "2",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "service",
      policy,
    };
    const repository = {
      getRepositorySettings: sinon.stub().resolves(settings),
      transition: sinon.stub().resolves(true),
      replaceSourceManifest: sinon.stub().resolves(),
      createWorkUnits: sinon.stub().resolves(),
      listWorkUnits: sinon.stub().resolves([]),
      listFindings: sinon.stub().resolves([]),
      listFiles: sinon.stub().resolves([]),
      claimPublication: sinon.stub(),
      beginFailure: sinon.stub().resolves(true),
    } as unknown as CodeReviewRepository;
    const initialSnapshot = {
      state: "open",
      draft: false,
      title: "Review race",
      body: "",
      baseRevision: "base",
      headRevision: "head",
      mergeBaseRevision: "merge-base",
    };
    const github = {
      getPullRequest: sinon.stub()
        .onFirstCall().resolves(initialSnapshot)
        .onSecondCall().resolves(initialSnapshot)
        .onThirdCall().resolves({ ...initialSnapshot, headRevision: "new-head" }),
      listChangedFiles: sinon.stub().resolves([]),
      publishReview: sinon.stub(),
      completeCheck: sinon.stub().resolves(),
    } as unknown as GitHubCodeReviewGateway;
    const runtime = {
      worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
    } as unknown as CodeReviewRuntimeConfig;
    const reportService = {
      resolve: sinon.stub().resolves({ overview: "Overview", changes: ["Change"], version: 1 }),
    } as unknown as CodeReviewReportAppService;
    const service = new ProcessCodeReviewAppService(
      repository,
      github,
      { estimateReviewInputTokens: () => 0 } as unknown as CodeReviewAgent,
      runtime,
      { attach: async (input: { files: readonly unknown[]; manifest: readonly unknown[] }) => ({
        evidenceFiles: input.files,
        manifest: input.manifest,
      }) } as unknown as CodeReviewRepositoryInstructionAppService,
      reportService,
      { requireActive: sinon.stub().resolves({
        status: "active",
        permissions: { metadata: "read", contents: "read", pull_requests: "write", checks: "write" },
      }) } as unknown as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      prompts,
    );

    let error: unknown;
    try {
      await service.process({
        review,
        leaseToken: "review-lease",
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      });
    } catch (caught) {
      error = caught;
    }

    expect((error as Error).message).to.include("revision changed");
    sinon.assert.calledThrice(github.getPullRequest as sinon.SinonStub);
    sinon.assert.notCalled(github.publishReview as sinon.SinonStub);
    sinon.assert.notCalled(repository.claimPublication as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(
      repository.beginFailure as sinon.SinonStub,
      "review-1",
      "review-lease",
      "stale_revision",
    );
    sinon.assert.notCalled(github.completeCheck as sinon.SinonStub);
  });

  it("rejects a revision change that occurs while changed files are paginated", async () => {
    const policy = createPolicy();
    const review = createReview(
      policy,
      computeEffectiveCodeReviewPolicyHash(policy, promptBundle().contentHash, "service"),
    );
    const repository = {
      transition: sinon.stub().resolves(true),
      replaceSourceManifest: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const initialSnapshot = {
      pullRequestNumber: review.pullRequestNumber,
      state: "open",
      draft: false,
      title: "Review pagination race",
      body: "",
      baseRevision: review.revision.baseRevision,
      headRevision: review.revision.headRevision,
      mergeBaseRevision: review.revision.mergeBaseRevision,
      changedFileCount: 0,
    };
    const github = {
      listChangedFiles: sinon.stub().resolves([]),
      getPullRequest: sinon.stub().resolves({
        ...initialSnapshot,
        headRevision: "new-head",
      }),
    } as unknown as GitHubCodeReviewGateway;
    const service = createMinimalService(repository, promptBundle(), github);

    let failure: unknown;
    try {
      await (service as any).prepareSource(
        {
          review,
          leaseToken: "review-lease",
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
        {
          repositoryId: "1",
          owner: "gaia-framework",
          name: "example",
          installationId: "2",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        },
        initialSnapshot,
      );
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.include("revision changed");
    sinon.assert.calledOnce(github.listChangedFiles as sinon.SinonStub);
    sinon.assert.calledOnce(github.getPullRequest as sinon.SinonStub);
    sinon.assert.notCalled(repository.replaceSourceManifest as sinon.SinonStub);
  });

  it("rejects incomplete file-summary coverage from a custom agent before persistence", async () => {
    const policy = createPolicy();
    const saveWorkUnitResult = sinon.stub();
    const failWorkUnit = sinon.stub().resolves();
    const deferWorkUnit = sinon.stub().resolves(true);
    const repository = {
      leaseWorkUnit: sinon.stub().resolves({
        workUnit: { status: "processing" },
        leaseToken: "unit-lease",
        attemptCount: 1,
      }),
      saveWorkUnitResult,
      failWorkUnit,
      deferWorkUnit,
    } as unknown as CodeReviewRepository;
    const agent = {
      review: sinon.stub().resolves({
        files: [],
        findings: [],
        unitOverview: "Reviewed the assigned file.",
        unitChanges: ["Updated the assigned file."],
      }),
    } as unknown as CodeReviewAgent;
    const runtime = {
      worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
    } as unknown as CodeReviewRuntimeConfig;
    const service = new ProcessCodeReviewAppService(
      repository,
      {} as GitHubCodeReviewGateway,
      agent,
      runtime,
      {} as CodeReviewRepositoryInstructionAppService,
      {} as CodeReviewReportAppService,
      {} as CodeReviewGitHubInstallationService,
      activeServiceUsers(),
      promptBundle(),
    );
    const file = {
      path: "src/example.ts",
      status: "modified",
      patch: "@@ -1 +1 @@\n-old\n+new",
      headContent: "new",
      headContentHash: "a".repeat(64),
      applicableInstructions: Object.freeze([]),
    };
    const invoke = service as unknown as {
      processWorkUnit(
        lease: unknown,
        settings: unknown,
        snapshot: unknown,
        changedFiles: readonly unknown[],
        unit: unknown,
        acceptedCount: number,
      ): Promise<number>;
    };

    let failure: unknown;
    try {
      await invoke.processWorkUnit(
        {
          review: createReview(
            policy,
            computeEffectiveCodeReviewPolicyHash(policy, promptBundle().contentHash, "service"),
          ),
          leaseToken: "review-lease",
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
        {
          repositoryId: "1",
          owner: "gaia-framework",
          name: "example",
          installationId: "2",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        },
        { title: "Review", body: "" },
        [{ path: file.path }],
        {
          persisted: { id: "unit-1", filePaths: Object.freeze([file.path]) },
          files: Object.freeze([file]),
        },
        0,
      );
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("Code review was deferred for retry");
    sinon.assert.notCalled(saveWorkUnitResult);
    sinon.assert.notCalled(failWorkUnit);
    sinon.assert.calledOnce(deferWorkUnit);
    expect(deferWorkUnit.firstCall.args[0]).to.include({
      reviewId: "review-1",
      workUnitId: "unit-1",
      reviewLeaseToken: "review-lease",
      workUnitLeaseToken: "unit-lease",
      errorCode: "agent_output_semantic_file_summary_coverage_retry_scheduled",
    });
  });

  it("counts source bytes even when the adapter excludes the loaded file", async () => {
    const policy = {
      ...createPolicy(),
      limits: {
        ...createPolicy().limits,
        maximumFileBytes: 10,
        maximumFetchedSourceBytes: 10,
      },
    };
    const readChangedFile = sinon.stub().resolves({
      path: "link",
      binary: false,
      exclusionReason: "symlink",
      sizeBytes: 6,
    });
    const service = createMinimalService(
      {} as CodeReviewRepository,
      promptBundle(),
      { readChangedFile } as unknown as GitHubCodeReviewGateway,
    );
    const invoke = service as unknown as {
      loadSource(
        settings: unknown,
        snapshot: unknown,
        changedFiles: readonly unknown[],
      ): Promise<unknown>;
    };
    const changedFiles = ["first", "second"].map(path => ({
      path,
      status: "modified",
      additions: 0,
      deletions: 0,
      changes: 0,
      blobSha: "a".repeat(40),
    }));

    let failure: unknown;
    try {
      await invoke.loadSource(
        {
          repositoryId: "1",
          owner: "gaia-framework",
          name: "example",
          installationId: "2",
          appProfile: "codeReview",
          enabled: true,
          executionServiceUserId: "service",
          policy,
        },
        {},
        changedFiles,
      );
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("Fetched source exceeds the configured review limit");
    expect(readChangedFile.secondCall.args[3]).to.deep.equal({ maximumBytes: 4 });
  });

  it("bounds invalid agent-output retries independently from transient provider retries", async () => {
    const deferWorkUnit = sinon.stub().resolves(true);
    const failWorkUnit = sinon.stub().resolves();
    const repository = {
      deferWorkUnit,
      failWorkUnit,
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, promptBundle());
    const invoke = service as unknown as {
      handleWorkUnitFailure(
        lease: unknown,
        workUnitId: string,
        workUnitLease: { leaseToken: string; attemptCount: number },
        error: unknown,
      ): Promise<never>;
    };
    const lease = {
      review: createReview(createPolicy(), "a".repeat(64)),
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    };

    let deferred: unknown;
    try {
      await invoke.handleWorkUnitFailure(
        lease,
        "unit-1",
        { leaseToken: "unit-lease", attemptCount: 1 },
        new CodeReviewAgentOutputError("semantic", undefined, "finding_location"),
      );
    } catch (error) {
      deferred = error;
    }

    expect((deferred as Error).message).to.equal("Code review was deferred for retry");
    sinon.assert.calledOnceWithMatch(deferWorkUnit, {
      errorCode: "agent_output_semantic_finding_location_retry_scheduled",
    });

    let exhausted: unknown;
    try {
      await invoke.handleWorkUnitFailure(
        lease,
        "unit-1",
        { leaseToken: "unit-lease-2", attemptCount: 2 },
        new CodeReviewAgentOutputError("semantic", undefined, "finding_location"),
      );
    } catch (error) {
      exhausted = error;
    }

    expect((exhausted as Error).message).to.equal("Code-review work unit exhausted its retry policy");
    expect((exhausted as Error).cause).to.be.instanceOf(CodeReviewAgentOutputError);
    sinon.assert.calledOnceWithExactly(
      failWorkUnit,
      "review-1",
      "unit-1",
      "unit-lease-2",
      "agent_output_semantic_finding_location_invalid",
    );
  });

  it("recognizes retryable provider failures through sanitized error causes", async () => {
    const deferWorkUnit = sinon.stub().resolves(true);
    const repository = {
      deferWorkUnit,
      failWorkUnit: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, promptBundle());
    const invoke = service as unknown as {
      handleWorkUnitFailure(
        lease: unknown,
        workUnitId: string,
        workUnitLease: { leaseToken: string; attemptCount: number },
        error: unknown,
      ): Promise<never>;
    };
    const transportError = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    const sanitizedError = new Error("Provider request failed", { cause: transportError });

    try {
      await invoke.handleWorkUnitFailure(
        {
          review: createReview(createPolicy(), "a".repeat(64)),
          leaseToken: "review-lease",
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
        "unit-1",
        { leaseToken: "unit-lease", attemptCount: 1 },
        sanitizedError,
      );
    } catch {
      // The private method signals a durable deferral by throwing.
    }

    sinon.assert.calledOnceWithMatch(deferWorkUnit, {
      errorCode: "provider_retry_scheduled",
    });
    sinon.assert.notCalled(repository.failWorkUnit as sinon.SinonStub);
  });

  it("retries provider responses that exhaust their output budget", async () => {
    const deferWorkUnit = sinon.stub().resolves(true);
    const repository = {
      deferWorkUnit,
      failWorkUnit: sinon.stub(),
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(repository, promptBundle());
    const invoke = service as unknown as {
      handleWorkUnitFailure(
        lease: unknown,
        workUnitId: string,
        workUnitLease: { leaseToken: string; attemptCount: number },
        error: unknown,
      ): Promise<never>;
    };
    const incomplete = Object.assign(new Error("Provider response was incomplete"), {
      code: "EGAIA_LLM_RESPONSE_INCOMPLETE",
    });

    try {
      await invoke.handleWorkUnitFailure(
        {
          review: createReview(createPolicy(), "a".repeat(64)),
          leaseToken: "review-lease",
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
        "unit-1",
        { leaseToken: "unit-lease", attemptCount: 1 },
        incomplete,
      );
    } catch {
      // A durable retry is signalled to the worker by throwing.
    }

    sinon.assert.calledOnceWithMatch(deferWorkUnit, {
      errorCode: "provider_retry_scheduled",
    });
    sinon.assert.notCalled(repository.failWorkUnit as sinon.SinonStub);
  });

  it("does not reschedule a review after a work unit exhausts provider retries", async () => {
    const failWorkUnit = sinon.stub().resolves();
    const deferReview = sinon.stub().resolves(true);
    const beginFailure = sinon.stub().resolves(true);
    const getRepositorySettings = sinon.stub().resolves({
      repositoryId: "1",
      owner: "gaia-framework",
      name: "example",
      installationId: "2",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "service",
      policy: createPolicy(),
    });
    const completeCheck = sinon.stub().resolves();
    const repository = {
      failWorkUnit,
      deferReview,
      beginFailure,
      getRepositorySettings,
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(
      repository,
      promptBundle(),
      { completeCheck } as unknown as GitHubCodeReviewGateway,
    );
    const invoke = service as unknown as {
      handleWorkUnitFailure(
        lease: unknown,
        workUnitId: string,
        workUnitLease: { leaseToken: string; attemptCount: number },
        error: unknown,
      ): Promise<never>;
      handleProcessFailure(lease: unknown, error: unknown): Promise<void>;
    };
    const lease = {
      review: {
        ...createReview(createPolicy(), "a".repeat(64)),
        checkRunId: "check-1",
      },
      leaseToken: "review-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    };
    const transportError = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    let terminalWorkUnitError: unknown;

    try {
      await invoke.handleWorkUnitFailure(
        lease,
        "unit-1",
        { leaseToken: "unit-lease", attemptCount: 8 },
        new Error("Provider request failed", { cause: transportError }),
      );
    } catch (error) {
      terminalWorkUnitError = error;
    }

    let processFailure: unknown;
    try {
      await invoke.handleProcessFailure(lease, terminalWorkUnitError);
    } catch (error) {
      processFailure = error;
    }

    expect(processFailure).to.equal(terminalWorkUnitError);
    sinon.assert.notCalled(deferReview);
    sinon.assert.calledOnceWithExactly(failWorkUnit, "review-1", "unit-1", "unit-lease", "provider_unavailable");
    sinon.assert.calledOnceWithExactly(
      beginFailure,
      "review-1",
      "review-lease",
      "provider_unavailable",
    );
    sinon.assert.notCalled(completeCheck);
  });

  it("settles a failed Check before making the durable review terminal", async () => {
    const order: string[] = [];
    const completeFailure = sinon.stub().callsFake(async () => {
      order.push("durable");
      return true;
    });
    const completeCheck = sinon.stub().callsFake(async () => {
      order.push("remote");
    });
    const repository = {
      getRepositorySettings: sinon.stub().resolves({
        repositoryId: "1",
        owner: "gaia-framework",
        name: "example",
        installationId: "2",
        appProfile: "codeReview",
        enabled: true,
        executionServiceUserId: "service",
        policy: createPolicy(),
      }),
      completeFailure,
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(
      repository,
      promptBundle(),
      { completeCheck } as unknown as GitHubCodeReviewGateway,
    );
    const lease = {
      review: {
        ...createReview(createPolicy(), "a".repeat(64)),
        status: "failing" as const,
        checkRunId: "check-1",
        errorCode: "provider_unavailable",
      },
      leaseToken: "failure-lease",
      attemptCount: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    };

    await service.process(lease);

    sinon.assert.calledOnceWithMatch(completeCheck, {
      checkRunId: "check-1",
      conclusion: "action_required",
      summary: sinon.match("Operational category: provider_unavailable"),
    });
    sinon.assert.calledOnceWithExactly(completeFailure, "review-1", "failure-lease");
    expect(order).to.deep.equal(["remote", "durable"]);
  });

  it("terminalizes a failed review after Check settlement exhausts its retry policy", async () => {
    const completeFailure = sinon.stub().resolves(true);
    const deferReview = sinon.stub().resolves(true);
    const repository = {
      getRepositorySettings: sinon.stub().resolves({
        repositoryId: "1",
        owner: "gaia-framework",
        name: "example",
        installationId: "2",
        appProfile: "codeReview",
        enabled: true,
        executionServiceUserId: "service",
        policy: createPolicy(),
      }),
      completeFailure,
      deferReview,
    } as unknown as CodeReviewRepository;
    const service = createMinimalService(
      repository,
      promptBundle(),
      { completeCheck: sinon.stub().rejects(new Error("GitHub unavailable")) } as unknown as GitHubCodeReviewGateway,
    );

    await service.process({
      review: {
        ...createReview(createPolicy(), "a".repeat(64)),
        status: "failing",
        checkRunId: "check-1",
        errorCode: "provider_unavailable",
      },
      leaseToken: "failure-lease",
      attemptCount: 8,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    sinon.assert.notCalled(deferReview);
    sinon.assert.calledOnceWithExactly(
      completeFailure,
      "review-1",
      "failure-lease",
      "failure_check_unsettled",
    );
  });
});

function activeServiceUsers(): CodeReviewServiceUserAuthority {
  return { isActiveServiceUser: sinon.stub().resolves(true) };
}

function promptBundle(): CodeReviewPromptBundle {
  return Object.freeze({
    reviewInstructions: "review",
    verificationInstructions: "verify",
    reportInstructions: "report",
    contentHash: "b".repeat(64),
  });
}

function createMinimalService(
  repository: CodeReviewRepository,
  prompts: CodeReviewPromptBundle,
  github: GitHubCodeReviewGateway = {} as GitHubCodeReviewGateway,
): ProcessCodeReviewAppService {
  return new ProcessCodeReviewAppService(
    repository,
    github,
    {} as CodeReviewAgent,
    {
      worker: () => ({ leaseDurationMs: 60_000, maxAttempts: 8, pollIntervalMs: 5_000 }),
    } as unknown as CodeReviewRuntimeConfig,
    {} as CodeReviewRepositoryInstructionAppService,
    {} as CodeReviewReportAppService,
    {} as CodeReviewGitHubInstallationService,
    activeServiceUsers(),
    prompts,
  );
}

function createReview(policy: CodeReviewPolicy, effectivePolicyHash: string): CodeReview {
  return Object.freeze({
    id: "review-1",
    provider: "github",
    repositoryId: "1",
    pullRequestNumber: 6,
    revision: {
      baseRevision: "base",
      headRevision: "head",
      mergeBaseRevision: "merge-base",
    },
    effectivePolicyHash,
    reviewGeneration: 1,
    status: "queued",
    coverageStatus: "complete",
    mode: "advisory",
    model: policy.model,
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
    generatedPathPatterns: ["**/dist/**"],
  });
}
