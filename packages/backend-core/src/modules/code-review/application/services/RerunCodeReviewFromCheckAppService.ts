import { createHash } from "node:crypto";
import { inject, injectable } from "inversify";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import { computeEffectiveCodeReviewPolicyHash } from "../../domain/models/CodeReviewPolicy.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import { CodeReviewApplicationTypes } from "../di/types.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import { assertCodeReviewInstallationPermissions } from "./CodeReviewInstallationPolicy.js";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import { settleFailedCheckPublication } from "./CodeReviewCheckFailureHandler.js";

export interface RerunCodeReviewFromCheckInput {
  readonly deliveryId: string;
  readonly eventAction: "rerequested" | "requested_action";
  readonly sourceReviewId: string;
  readonly checkRunId: string;
  readonly repositoryId: string;
  readonly repositoryName: string;
  readonly installationId: string;
  readonly sourceHeadRevision: string;
}

export class CodeReviewCheckRerunRejectedError extends Error {
  constructor() {
    super("Code-review Check rerun was rejected");
    this.name = "CodeReviewCheckRerunRejectedError";
  }
}

@injectable()
export class RerunCodeReviewFromCheckAppService {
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

  async rerun(input: RerunCodeReviewFromCheckInput): Promise<CodeReview> {
    if (!this.runtime.isEnabled()) throw new CodeReviewCheckRerunRejectedError();
    const source = await this.repository.getByCheckRunId(input.checkRunId);
    if (!source) throw new CodeReviewCheckRerunRejectedError();
    if (
      source.id !== input.sourceReviewId
      || source.repositoryId !== input.repositoryId
      || source.revision.headRevision !== input.sourceHeadRevision
      || (source.status !== "completed" && source.status !== "failed")
    ) {
      throw new CodeReviewCheckRerunRejectedError();
    }
    const settings = await this.repository.getRepositorySettings(source.repositoryId);
    if (
      !settings?.enabled
      || settings.installationId !== input.installationId
      || `${settings.owner}/${settings.name}`.toLowerCase() !== input.repositoryName.toLowerCase()
    ) {
      throw new CodeReviewCheckRerunRejectedError();
    }
    const installation = await this.installations.requireActive(settings.appProfile, settings.installationId);
    assertCodeReviewInstallationPermissions(installation);
    const snapshot = await this.github.getPullRequest(settings, source.pullRequestNumber);
    if (snapshot.state !== "open" || snapshot.draft) {
      throw new CodeReviewCheckRerunRejectedError();
    }
    const review = await this.repository.createOrRecoverCheckRerun({
      sourceReviewId: source.id,
      deliveryIdHash: createHash("sha256").update(input.deliveryId, "utf8").digest("hex"),
      eventAction: input.eventAction,
      repository: settings,
      pullRequestNumber: source.pullRequestNumber,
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
    if (review.checkRunId) return review;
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
