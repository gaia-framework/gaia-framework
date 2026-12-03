import { createHash } from "node:crypto";
import { inject, injectable } from "inversify";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import { computeEffectiveCodeReviewPolicyHash } from "../../domain/models/CodeReviewPolicy.js";
import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import type {
  GitHubCodeReviewGateway,
  GitHubPullRequestSnapshot,
} from "../ports/GitHubCodeReviewGateway.js";
import type { VerifiedGitHubActionsIdentity } from "../ports/GitHubActionsOidcVerifier.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import { CodeReviewApplicationTypes } from "../di/types.js";
import { assertCodeReviewInstallationPermissions } from "./CodeReviewInstallationPolicy.js";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import {
  isAutomaticallyExcludedPullRequestAuthor,
  resolveCodeReviewTrigger,
} from "./CodeReviewTriggerPolicy.js";
import { settleFailedCheckPublication } from "./CodeReviewCheckFailureHandler.js";
import { cancelActiveCodeReviews } from "./CodeReviewCancellationService.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

export interface RequestCodeReviewInput {
  readonly identity: VerifiedGitHubActionsIdentity;
  readonly pullRequestNumber: number;
  readonly eventAction: string;
  readonly rerun?: boolean;
}

export interface RequestCodeReviewResult {
  readonly review?: CodeReview;
  readonly accepted: boolean;
  readonly reason?: "disabled" | "closed" | "draft" | "automated_actor_excluded";
  readonly checkUrl?: string;
}

@injectable()
export class RequestCodeReviewAppService {
  constructor(
    @inject(CodeReviewApplicationTypes.CodeReviewRepository)
    private readonly repository: CodeReviewRepository,
    @inject(CodeReviewApplicationTypes.GitHubCodeReviewGateway)
    private readonly github: GitHubCodeReviewGateway,
    @inject(CodeReviewApplicationTypes.CodeReviewRuntimeConfig)
    private readonly runtime: CodeReviewRuntimeConfig,
    @inject(CodeReviewApplicationTypes.CodeReviewGitHubInstallationService)
    private readonly installations: CodeReviewGitHubInstallationService,
    @inject(CodeReviewApplicationTypes.CodeReviewPromptBundle)
    private readonly prompts: CodeReviewPromptBundle,
  ) {}

  async request(input: RequestCodeReviewInput): Promise<RequestCodeReviewResult> {
    const context = await this.loadRequestContext(input);
    if ("result" in context) return context.result;
    const { settings, snapshot, trigger } = context;
    const policyHash = computeEffectiveCodeReviewPolicyHash(
      settings.policy,
      this.prompts.contentHash,
      settings.executionServiceUserId,
    );
    const review = await this.repository.createOrRecoverFromTrigger({
      repository: settings,
      pullRequestNumber: input.pullRequestNumber,
      baseRevision: snapshot.baseRevision,
      headRevision: snapshot.headRevision,
      mergeBaseRevision: snapshot.mergeBaseRevision,
      policyHash,
      rerun: trigger.rerun,
      trigger: {
        jtiHash: createHash("sha256").update(input.identity.jti, "utf8").digest("hex"),
        repositoryId: settings.repositoryId,
        runId: input.identity.workflowRunId,
        runAttempt: input.identity.workflowRunAttempt,
        expiresAt: input.identity.expiresAt,
      },
    });
    if (review.checkRunId) return { review, accepted: true };
    const publicationClaim = await this.repository.claimPublication(
      review.id,
      "check",
      review.id,
      new Date(),
      this.runtime.worker().leaseDurationMs,
    );
    if (publicationClaim.status === "busy") return { review, accepted: true };
    if (publicationClaim.status === "completed") {
      if (!publicationClaim.remoteId) throw new Error("Completed Check publication is missing its remote ID");
      await this.repository.setCheckRun(review.id, publicationClaim.remoteId);
      return {
        review: Object.freeze({ ...review, checkRunId: publicationClaim.remoteId }),
        accepted: true,
        checkUrl: publicationClaim.remoteUrl,
      };
    }
    let createdCheck: { id: string; url?: string } | undefined;
    try {
      const check = await this.github.createOrRecoverCheck(settings, snapshot, review.id);
      createdCheck = check;
      if (this.runtime.failAfterCheckCreation()) {
        throw new Error("Injected code-review check acknowledgement failure");
      }
      await this.repository.setCheckRun(review.id, check.id);
      const publicationCompleted = await this.repository.completePublication(
        review.id,
        "check",
        review.id,
        publicationClaim.leaseToken,
        check.id,
        check.url,
      );
      if (!publicationCompleted) {
        return {
          review: Object.freeze({ ...review, checkRunId: check.id }),
          accepted: true,
          checkUrl: check.url,
        };
      }
      return {
        review: Object.freeze({ ...review, checkRunId: check.id }),
        accepted: true,
        checkUrl: check.url,
      };
    } catch (error) {
      await settleFailedCheckPublication({
        repository: this.repository,
        github: this.github,
        settings,
        reviewId: review.id,
        publicationLeaseToken: publicationClaim.leaseToken,
        checkRunId: createdCheck?.id,
        summary: "GAIA could not durably enqueue this review. Rerun the workflow after the backend recovers.",
        failure: error,
      });
      throw error;
    }
  }

  private async loadRequestContext(input: RequestCodeReviewInput): Promise<
  | { readonly result: RequestCodeReviewResult }
  | {
    readonly settings: CodeReviewRepositorySettings;
    readonly snapshot: GitHubPullRequestSnapshot;
    readonly trigger: ReturnType<typeof resolveCodeReviewTrigger>;
  }> {
    if (!Number.isSafeInteger(input.pullRequestNumber) || input.pullRequestNumber < 1) {
      throw new CodeReviewValidationError("pullRequestNumber must be a positive integer");
    }
    const trigger = resolveCodeReviewTrigger({
      identity: input.identity,
      eventAction: input.eventAction,
      explicitRerun: input.rerun,
    });
    if (!this.runtime.isEnabled()) {
      return { result: { accepted: false, reason: "disabled" } as RequestCodeReviewResult };
    }
    const settings = await this.repository.getRepositorySettings(input.identity.repositoryId);
    if (!settings?.enabled) {
      return { result: { accepted: false, reason: "disabled" } as RequestCodeReviewResult };
    }
    if (`${settings.owner}/${settings.name}`.toLowerCase() !== input.identity.repository.toLowerCase()) {
      throw new CodeReviewValidationError("OIDC repository name does not match its enabled repository ID");
    }
    const installation = await this.installations.requireActive(settings.appProfile, settings.installationId);
    assertCodeReviewInstallationPermissions(installation);
    const snapshot = await this.github.getPullRequest(settings, input.pullRequestNumber);
    if (
      snapshot.state === "open"
      && !snapshot.draft
      && !isAutomaticallyExcludedPullRequestAuthor(snapshot.authorLogin, input.identity)
    ) {
      return { settings, snapshot, trigger };
    }
    await cancelActiveCodeReviews({
      repository: this.repository,
      github: this.github,
      settings,
      repositoryId: settings.repositoryId,
      pullRequestNumber: input.pullRequestNumber,
    });
    return {
      result: {
        accepted: false,
        reason: resolveDeclinedReviewReason(snapshot, input.identity),
      } as RequestCodeReviewResult,
    };
  }
}

function resolveDeclinedReviewReason(
  snapshot: GitHubPullRequestSnapshot,
  identity: VerifiedGitHubActionsIdentity,
): "closed" | "draft" | "automated_actor_excluded" {
  if (snapshot.state === "closed") return "closed";
  if (snapshot.draft) return "draft";
  if (isAutomaticallyExcludedPullRequestAuthor(snapshot.authorLogin, identity)) {
    return "automated_actor_excluded";
  }
  throw new Error("Open pull request was declined without a supported reason");
}
