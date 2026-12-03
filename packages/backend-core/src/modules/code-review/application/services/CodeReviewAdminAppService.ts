import { inject, injectable } from "inversify";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import {
  assertValidCodeReviewPolicy,
  type CodeReviewPolicy,
} from "../../domain/models/CodeReviewPolicy.js";
import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewServiceUserAuthority } from "../ports/CodeReviewServiceUserAuthority.js";
import { CodeReviewApplicationTypes } from "../di/types.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import { computeEffectiveCodeReviewPolicyHash } from "../../domain/models/CodeReviewPolicy.js";
import { assertCodeReviewInstallationPermissions } from "./CodeReviewInstallationPolicy.js";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import { cancelCodeReview } from "./CodeReviewCancellationService.js";
import { settleFailedCheckPublication } from "./CodeReviewCheckFailureHandler.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

@injectable()
export class CodeReviewAdminAppService {
  constructor(
    @inject(CodeReviewApplicationTypes.CodeReviewRepository)
    private readonly repository: CodeReviewRepository,
    @inject(CodeReviewApplicationTypes.CodeReviewRuntimeConfig)
    private readonly runtime: CodeReviewRuntimeConfig,
    @inject(CodeReviewApplicationTypes.CodeReviewServiceUserAuthority)
    private readonly serviceUsers: CodeReviewServiceUserAuthority,
    @inject(CodeReviewApplicationTypes.CodeReviewGitHubInstallationService)
    private readonly installations: CodeReviewGitHubInstallationService,
    @inject(CodeReviewApplicationTypes.GitHubCodeReviewGateway)
    private readonly github: GitHubCodeReviewGateway,
    @inject(CodeReviewApplicationTypes.CodeReviewPromptBundle)
    private readonly prompts: CodeReviewPromptBundle,
  ) {}

  async listInstallations() {
    return this.installations.list(this.runtime.appProfile());
  }

  async reconcileInstallations() {
    return this.installations.reconcile(this.runtime.appProfile());
  }

  async listRepositories(): Promise<readonly CodeReviewRepositorySettings[]> {
    return this.repository.listRepositorySettings();
  }

  async listAccessibleRepositories(installationId: string) {
    await this.installations.requireActive(this.runtime.appProfile(), installationId);
    return this.github.listAccessibleRepositories(this.runtime.appProfile(), installationId);
  }

  async saveRepository(input: {
    repositoryId: string;
    owner: string;
    name: string;
    installationId: string;
    enabled: boolean;
    executionServiceUserId: string;
    policy?: CodeReviewPolicy;
  }, configuredByUserId: string): Promise<void> {
    if (!/^\d+$/.test(input.repositoryId) || !/^\d+$/.test(input.installationId)) {
      throw new CodeReviewValidationError("GitHub repository and installation IDs must be numeric strings");
    }
    const existing = await this.repository.getRepositorySettings(input.repositoryId);
    if (!input.enabled) {
      if (!existing) {
        throw new CodeReviewValidationError("A repository must be enabled once before it can be saved as disabled");
      }
      const policy = input.policy ?? existing.policy;
      assertValidAdminPolicy(policy);
      await this.repository.saveRepositorySettings(Object.freeze({
        ...existing,
        enabled: false,
        policy,
      }), configuredByUserId);
      return;
    }
    const policy = input.policy ?? existing?.policy ?? this.runtime.defaultPolicy();
    assertValidAdminPolicy(policy);
    if (!await this.serviceUsers.isActiveServiceUser(input.executionServiceUserId)) {
      throw new CodeReviewValidationError("Code review requires an active service user");
    }
    const installation = await this.installations.requireActive(this.runtime.appProfile(), input.installationId);
    assertCodeReviewInstallationPermissions(installation);
    const accessibleRepositories = await this.github.listAccessibleRepositories(
      this.runtime.appProfile(),
      input.installationId,
    );
    const repository = accessibleRepositories.find(candidate => candidate.repositoryId === input.repositoryId);
    if (!repository) {
      throw new CodeReviewValidationError("Repository is not accessible to the selected GitHub App installation");
    }
    if (repository.owner !== input.owner.trim() || repository.name !== input.name.trim()) {
      throw new CodeReviewValidationError("Repository identity does not match the selected GitHub repository ID");
    }
    await this.repository.saveRepositorySettings(Object.freeze({
      repositoryId: input.repositoryId,
      owner: repository.owner,
      name: repository.name,
      installationId: input.installationId,
      appProfile: this.runtime.appProfile(),
      enabled: input.enabled,
      executionServiceUserId: input.executionServiceUserId,
      policy,
    }), configuredByUserId);
  }

  async listReviews(limit = 50): Promise<readonly CodeReview[]> {
    const normalizedLimit = Number.isFinite(limit) ? Math.trunc(limit) : 50;
    return this.repository.list(Math.min(Math.max(normalizedLimit, 1), 100));
  }

  async cancel(reviewId: string): Promise<boolean> {
    const review = await this.repository.get(reviewId);
    if (!review) return false;
    const settings = await this.repository.getRepositorySettings(review.repositoryId);
    if (!settings) {
      if (review.checkRunId) {
        throw new CodeReviewValidationError(
          "Repository settings are unavailable; restore the binding before cancelling its GitHub Check",
        );
      }
      if (!await this.repository.claimCancellation(reviewId)) return false;
      return this.repository.completeCancellation(reviewId);
    }
    return cancelCodeReview({
      repository: this.repository,
      github: this.github,
      settings,
      review,
    });
  }

  async rerun(reviewId: string): Promise<CodeReview> {
    if (!this.runtime.isEnabled()) throw new CodeReviewValidationError("Code review is disabled");
    const previous = await this.repository.get(reviewId);
    if (!previous) throw new CodeReviewValidationError("Code review was not found");
    const settings = await this.repository.getRepositorySettings(previous.repositoryId);
    if (!settings?.enabled) throw new CodeReviewValidationError("Repository review is disabled");
    if (!await this.serviceUsers.isActiveServiceUser(settings.executionServiceUserId)) {
      throw new CodeReviewValidationError("Code review requires an active service user");
    }
    const installation = await this.installations.requireActive(settings.appProfile, settings.installationId);
    assertCodeReviewInstallationPermissions(installation);
    const snapshot = await this.github.getPullRequest(settings, previous.pullRequestNumber);
    if (snapshot.state !== "open" || snapshot.draft) {
      throw new CodeReviewValidationError("Pull request is not reviewable");
    }
    const review = await this.repository.createOrRecover({
      repository: settings,
      pullRequestNumber: previous.pullRequestNumber,
      baseRevision: snapshot.baseRevision,
      headRevision: snapshot.headRevision,
      mergeBaseRevision: snapshot.mergeBaseRevision,
      policyHash: computeEffectiveCodeReviewPolicyHash(
        settings.policy,
        this.prompts.contentHash,
        settings.executionServiceUserId,
      ),
      rerun: true,
    });
    const claim = await this.repository.claimPublication(
      review.id,
      "check",
      review.id,
      new Date(),
      this.runtime.worker().leaseDurationMs,
    );
    if (claim.status === "busy") return review;
    if (claim.status === "completed") {
      if (!claim.remoteId) throw new Error("Completed Check publication is missing its remote ID");
      await this.repository.setCheckRun(review.id, claim.remoteId);
      return Object.freeze({ ...review, checkRunId: claim.remoteId });
    }
    let createdCheck: { id: string; url?: string } | undefined;
    try {
      const check = await this.github.createOrRecoverCheck(settings, snapshot, review.id);
      createdCheck = check;
      await this.repository.setCheckRun(review.id, check.id);
      const publicationCompleted = await this.repository.completePublication(
        review.id,
        "check",
        review.id,
        claim.leaseToken,
        check.id,
        check.url,
      );
      if (!publicationCompleted) return Object.freeze({ ...review, checkRunId: check.id });
      return Object.freeze({ ...review, checkRunId: check.id });
    } catch (error) {
      await settleFailedCheckPublication({
        repository: this.repository,
        github: this.github,
        settings,
        reviewId: review.id,
        publicationLeaseToken: claim.leaseToken,
        checkRunId: createdCheck?.id,
        summary: "GAIA could not durably enqueue this rerun. Request another review after the backend recovers.",
        failure: error,
      });
      throw error;
    }
  }
}

function assertValidAdminPolicy(policy: CodeReviewPolicy): void {
  try {
    assertValidCodeReviewPolicy(policy);
  } catch (error) {
    throw new CodeReviewValidationError(
      error instanceof Error ? error.message : "Code-review policy is invalid",
      { cause: error },
    );
  }
}
