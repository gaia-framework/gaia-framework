import { createHash } from "node:crypto";
import { inject, injectable } from "inversify";
import type { CodeReview } from "../../domain/models/CodeReview.js";
import type { ProposedCodeReviewFinding } from "../../domain/models/CodeReviewFinding.js";
import {
  computeInstructionBundleHash,
  type CodeReviewFileSummary,
  validateCodeReviewFileSummaries,
  validateCodeReviewWorkUnitSummary,
} from "../../domain/models/CodeReviewResult.js";
import {
  CodeReviewLeaseLostError,
  CodeReviewPolicyChangedError,
  CodeReviewRevisionStaleError,
  CodeReviewValidationError,
} from "../../domain/models/CodeReviewErrors.js";
import {
  computeEffectiveCodeReviewPolicyHash,
  type CodeReviewPolicy,
} from "../../domain/models/CodeReviewPolicy.js";
import {
  resolveCodeReviewSemanticValidationCode,
} from "../../domain/errors/CodeReviewSemanticValidationError.js";
import {
  computeCanonicalSourceHash,
  validateCodeReviewFindings,
} from "../../domain/services/CodeReviewFindingValidator.js";
import {
  classifyCodeReviewPath,
  isCompleteCodeReviewPatch,
} from "../../domain/services/CodeReviewSourcePolicy.js";
import type {
  CodeReviewLease,
  CodeReviewRepository,
  CodeReviewRepositorySettings,
  PersistedCodeReviewFile,
} from "../../domain/ports/CodeReviewRepository.js";
import {
  CodeReviewAgentOutputError,
  type CodeReviewAgent,
  type CodeReviewAgentRequest,
  type CodeReviewEvidenceFile,
} from "../ports/CodeReviewAgent.js";
import type {
  GitHubChangedFile,
  GitHubCodeReviewGateway,
  GitHubPullRequestSnapshot,
} from "../ports/GitHubCodeReviewGateway.js";
import type { CodeReviewRuntimeConfig } from "../ports/CodeReviewRuntimeConfig.js";
import type { CodeReviewPromptBundle } from "../ports/CodeReviewPromptBundle.js";
import { CodeReviewApplicationTypes } from "../di/types.js";
import type { CodeReviewGitHubInstallationService } from "../ports/CodeReviewGitHubInstallationService.js";
import type { CodeReviewServiceUserAuthority } from "../ports/CodeReviewServiceUserAuthority.js";
import { assertCodeReviewInstallationPermissions } from "./CodeReviewInstallationPolicy.js";
import { CodeReviewRepositoryInstructionAppService } from "./CodeReviewRepositoryInstructionAppService.js";
import { CodeReviewReportAppService } from "./CodeReviewReportAppService.js";
import {
  boundCodeReviewEvidenceToUnitBudget,
  planCodeReviewWorkUnits,
} from "./CodeReviewWorkUnitPlanner.js";
import { cancelCodeReview } from "./CodeReviewCancellationService.js";

@injectable()
export class ProcessCodeReviewAppService {
  constructor(
    @inject(CodeReviewApplicationTypes.CodeReviewRepository)
    private readonly repository: CodeReviewRepository,
    @inject(CodeReviewApplicationTypes.GitHubCodeReviewGateway)
    private readonly github: GitHubCodeReviewGateway,
    @inject(CodeReviewApplicationTypes.CodeReviewAgent)
    private readonly agent: CodeReviewAgent,
    @inject(CodeReviewApplicationTypes.CodeReviewRuntimeConfig)
    private readonly runtime: CodeReviewRuntimeConfig,
    @inject(CodeReviewApplicationTypes.CodeReviewRepositoryInstructionAppService)
    private readonly repositoryInstructions: CodeReviewRepositoryInstructionAppService,
    @inject(CodeReviewApplicationTypes.CodeReviewReportAppService)
    private readonly reportService: CodeReviewReportAppService,
    @inject(CodeReviewApplicationTypes.CodeReviewGitHubInstallationService)
    private readonly installations: CodeReviewGitHubInstallationService,
    @inject(CodeReviewApplicationTypes.CodeReviewServiceUserAuthority)
    private readonly serviceUsers: CodeReviewServiceUserAuthority,
    @inject(CodeReviewApplicationTypes.CodeReviewPromptBundle)
    private readonly prompts: CodeReviewPromptBundle,
  ) {}

  async process(lease: CodeReviewLease, abortSignal?: AbortSignal): Promise<void> {
    try {
      await this.processLease(lease, abortSignal);
    } catch (error) {
      await this.handleProcessFailure(lease, error, abortSignal);
    }
  }

  private async processLease(lease: CodeReviewLease, abortSignal?: AbortSignal): Promise<void> {
    if (lease.review.status === "cancelling") {
      await this.processCancellation(lease);
      return;
    }
    if (lease.review.status === "failing") {
      await this.processFailureSettlement(lease);
      return;
    }
    const context = await this.loadReviewContext(lease);
    if (!context) return;
    const source = await this.prepareSource(lease, context.settings, context.snapshot, abortSignal);
    await this.processWorkUnits(lease, context.settings, context.snapshot, source, abortSignal);
    const publication = await this.preparePublication(
      lease,
      source,
      abortSignal,
    );
    await this.publish(lease, publication, abortSignal);
  }

  private async loadReviewContext(lease: CodeReviewLease): Promise<{
    settings: CodeReviewRepositorySettings;
    snapshot: GitHubPullRequestSnapshot;
  } | undefined> {
    const { review } = lease;
    const settings = await this.repository.getRepositorySettings(review.repositoryId);
    if (!settings?.enabled) throw new CodeReviewValidationError("Repository review is disabled");
    if (!await this.serviceUsers.isActiveServiceUser(settings.executionServiceUserId)) {
      throw new CodeReviewPolicyChangedError("Code-review service user is no longer active");
    }
    assertCurrentPolicy(
      review.effectivePolicyHash,
      settings.policy,
      this.prompts.contentHash,
      settings.executionServiceUserId,
    );
    const installation = await this.installations.requireActive(settings.appProfile, settings.installationId);
    assertCodeReviewInstallationPermissions(installation);
    const snapshot = await this.github.getPullRequest(settings, review.pullRequestNumber);
    assertCurrentRevision(review.revision, snapshot);
    if (snapshot.state === "open" && !snapshot.draft) return { settings, snapshot };
    await this.requireDurableCancellation(settings, review);
    return undefined;
  }

  private async processCancellation(lease: CodeReviewLease): Promise<void> {
    const settings = await this.repository.getRepositorySettings(lease.review.repositoryId);
    if (!lease.review.checkRunId) {
      await requireCancellationCompletion(this.repository, lease);
      return;
    }
    if (!settings) {
      if (lease.attemptCount >= this.runtime.worker().maxAttempts) {
        await requireCancellationCompletion(
          this.repository,
          lease,
          "cancellation_settings_unavailable",
        );
        return;
      }
      return this.deferCancellation(lease, "cancellation_settings_unavailable");
    }
    try {
      await this.github.cancelCheck({
        settings,
        checkRunId: lease.review.checkRunId,
        reason: lease.review.supersededByReviewId ? "superseded" : "cancelled",
      });
      await requireCancellationCompletion(this.repository, lease);
    } catch (error) {
      if (isRetryableCodeReviewPublicationError(error)
        && lease.attemptCount < this.runtime.worker().maxAttempts) {
        return this.deferCancellation(lease, "cancellation_retry_scheduled");
      }
      await requireCancellationCompletion(
        this.repository,
        lease,
        "cancellation_cleanup_required",
      );
    }
  }

  private async prepareSource(
    lease: CodeReviewLease,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    abortSignal?: AbortSignal,
  ) {
    await requireTransition(this.repository, lease.review.id, lease.leaseToken, "loading_source");
    if (snapshot.changedFileCount > settings.policy.limits.maximumChangedFiles) {
      throw new CodeReviewValidationError("Changed-file limit exceeded");
    }
    const changedFiles = await this.github.listChangedFiles(settings, snapshot);
    const currentSnapshot = await this.github.getPullRequest(settings, snapshot.pullRequestNumber);
    assertCurrentRevision(lease.review.revision, currentSnapshot);
    enforceManifestLimits(changedFiles, settings.policy.limits.maximumChangedFiles, settings.policy.limits.maximumChangedLines);
    const loaded = await this.loadSource(settings, snapshot, changedFiles, abortSignal);
    const attached = await this.repositoryInstructions.attach({
      settings,
      snapshot,
      files: loaded.evidenceFiles,
      manifest: loaded.manifest,
    });
    await this.repository.replaceSourceManifest(
      lease.review.id,
      lease.leaseToken,
      attached.manifest,
    );
    const files = boundCodeReviewEvidenceToUnitBudget({
      files: attached.evidenceFiles,
      changedFilePaths: changedFiles.map(file => file.path),
      maximumTokens: settings.policy.limits.maximumEvidenceTokensPerWorkUnit,
      model: settings.policy.model,
      pullRequestTitle: snapshot.title,
      pullRequestBody: snapshot.body,
      agent: this.agent,
    });
    const units = planCodeReviewWorkUnits({
      reviewId: lease.review.id,
      files,
      changedFilePaths: changedFiles.map(file => file.path),
      maximumTokens: settings.policy.limits.maximumEvidenceTokensPerWorkUnit,
      maximumFiles: settings.policy.limits.maximumFilesPerWorkUnit,
      model: settings.policy.model,
      pullRequestTitle: snapshot.title,
      pullRequestBody: snapshot.body,
      agent: this.agent,
    });
    await this.repository.createWorkUnits(
      lease.review.id,
      lease.leaseToken,
      units.map(unit => unit.persisted),
    );
    return { changedFiles, evidenceFiles: attached.evidenceFiles, units };
  }

  private async processWorkUnits(
    lease: CodeReviewLease,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    source: Awaited<ReturnType<ProcessCodeReviewAppService["prepareSource"]>>,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    await requireTransition(this.repository, lease.review.id, lease.leaseToken, "reviewing");
    const persistedUnits = await this.repository.listWorkUnits(lease.review.id);
    const completedUnitIds = new Set(
      persistedUnits.filter(unit => unit.status === "completed").map(unit => unit.id),
    );
    let acceptedCount = (await this.repository.listFindings(lease.review.id)).length;
    for (const unit of source.units) {
      if (completedUnitIds.has(unit.persisted.id)) continue;
      acceptedCount = await this.processWorkUnit(
        lease,
        settings,
        snapshot,
        source.changedFiles,
        unit,
        acceptedCount,
        abortSignal,
      );
    }
  }

  private async processWorkUnit(
    lease: CodeReviewLease,
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    changedFiles: readonly GitHubChangedFile[],
    unit: Awaited<ReturnType<ProcessCodeReviewAppService["prepareSource"]>>["units"][number],
    acceptedCount: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    throwIfAborted(abortSignal);
    const worker = this.runtime.worker();
    const workUnitLease = await this.repository.leaseWorkUnit(
      lease.review.id,
      unit.persisted.id,
      lease.leaseToken,
      new Date(),
      worker.leaseDurationMs,
      worker.maxAttempts,
    );
    if (!workUnitLease) throw new CodeReviewLeaseLostError("Code-review work unit could not be leased");
    try {
      const request: CodeReviewAgentRequest = {
        serviceUserId: settings.executionServiceUserId,
        model: settings.policy.model,
        pullRequestTitle: snapshot.title,
        pullRequestBody: snapshot.body,
        changedFilePaths: changedFiles.map(file => file.path),
        files: unit.files,
        maximumAttempts: settings.policy.limits.maximumAgentAttempts,
        maximumOutputTokens: settings.policy.limits.maximumAgentOutputTokens,
        abortSignal,
      };
      const result = await this.agent.review(request);
      const { fileSummaries, unitSummary, validated } = validateAgentWorkUnitResult({
        result,
        files: unit.files,
        maximumFindings: settings.policy.limits.maximumFindings - acceptedCount,
        maximumSuggestionLines: settings.policy.limits.maximumSuggestionLines,
        maximumSuggestionBytes: settings.policy.limits.maximumSuggestionBytes,
      });
      const verified = await this.verifyBlockingFindings(
        request,
        validated,
        settings.policy.mode,
        settings.policy.verifier,
      );
      return await this.repository.saveWorkUnitResult(
        lease.review.id,
        lease.leaseToken,
        unit.persisted.id,
        workUnitLease.leaseToken,
        verified,
        fileSummaries.map(file => toFileSummary(file, unit.files)),
        unitSummary,
      );
    } catch (error) {
      await this.handleWorkUnitFailure(lease, unit.persisted.id, workUnitLease, error, abortSignal);
      throw error;
    }
  }

  private async handleWorkUnitFailure(
    lease: CodeReviewLease,
    workUnitId: string,
    workUnitLease: { readonly leaseToken: string; readonly attemptCount: number },
    error: unknown,
    abortSignal?: AbortSignal,
  ): Promise<never> {
    if (error instanceof CodeReviewLeaseLostError
      || error instanceof CodeReviewRevisionStaleError
      || abortSignal?.aborted) throw error;
    if (error instanceof CodeReviewValidationError) {
      await this.repository.failWorkUnit(lease.review.id, workUnitId, workUnitLease.leaseToken, "validation_failed");
      throw error;
    }
    const worker = this.runtime.worker();
    const retryLimit = error instanceof CodeReviewAgentOutputError
      ? Math.min(worker.maxAttempts, 2)
      : worker.maxAttempts;
    const retryable = error instanceof CodeReviewAgentOutputError
      || isRetryableCodeReviewOperationError(error);
    if (retryable && workUnitLease.attemptCount < retryLimit) {
      const deferred = await this.repository.deferWorkUnit({
        reviewId: lease.review.id,
        workUnitId,
        reviewLeaseToken: lease.leaseToken,
        workUnitLeaseToken: workUnitLease.leaseToken,
        errorCode: error instanceof CodeReviewAgentOutputError
          ? resolveAgentOutputErrorCode(error, "retry_scheduled")
          : "provider_retry_scheduled",
        nextAttemptAt: resolveCodeReviewRetryAt(new Date(), workUnitLease.attemptCount, worker.pollIntervalMs),
      });
      if (!deferred) throw new CodeReviewLeaseLostError("Code-review lease was lost while scheduling a retry");
      throw new CodeReviewDeferredError();
    }
    const terminalErrorCode = resolveTerminalWorkUnitErrorCode(error);
    await this.repository.failWorkUnit(
      lease.review.id,
      workUnitId,
      workUnitLease.leaseToken,
      terminalErrorCode,
    );
    throw new CodeReviewWorkUnitFailedError(terminalErrorCode, error);
  }

  private async preparePublication(
    lease: CodeReviewLease,
    source: Awaited<ReturnType<ProcessCodeReviewAppService["prepareSource"]>>,
    abortSignal?: AbortSignal,
  ) {
    await requireTransition(this.repository, lease.review.id, lease.leaseToken, "validating");
    const authority = await this.revalidatePublicationAuthority(lease, source);
    const findings = await this.repository.listFindings(lease.review.id);
    const files = await this.repository.listFiles(lease.review.id);
    const report = await this.reportService.resolve({
      reviewId: lease.review.id,
      reviewLeaseToken: lease.leaseToken,
      serviceUserId: authority.settings.executionServiceUserId,
      model: authority.settings.policy.model,
      maximumAttempts: authority.settings.policy.limits.maximumAgentAttempts,
      maximumOutputTokens: authority.settings.policy.limits.maximumAgentOutputTokens,
      maximumInputTokens: authority.settings.policy.limits.maximumReportInputTokens,
      abortSignal,
    });
    throwIfAborted(abortSignal);
    const finalAuthority = await this.revalidatePublicationAuthority(lease, source);
    await requireTransition(this.repository, lease.review.id, lease.leaseToken, "publishing");
    if (!lease.review.checkRunId) throw new CodeReviewValidationError("Review is missing its Check Run");
    return {
      settings: finalAuthority.settings,
      snapshot: finalAuthority.snapshot,
      findings,
      files,
      report,
    };
  }

  private async revalidatePublicationAuthority(
    lease: CodeReviewLease,
    source: Awaited<ReturnType<ProcessCodeReviewAppService["prepareSource"]>>,
  ): Promise<{
    settings: CodeReviewRepositorySettings;
    snapshot: GitHubPullRequestSnapshot;
  }> {
    const currentSettings = await this.repository.getRepositorySettings(lease.review.repositoryId);
    if (!currentSettings?.enabled) {
      throw new CodeReviewPolicyChangedError("Repository review policy changed during processing");
    }
    if (!await this.serviceUsers.isActiveServiceUser(currentSettings.executionServiceUserId)) {
      throw new CodeReviewPolicyChangedError("Code-review service user is no longer active");
    }
    assertCurrentPolicy(
      lease.review.effectivePolicyHash,
      currentSettings.policy,
      this.prompts.contentHash,
      currentSettings.executionServiceUserId,
    );
    const installation = await this.installations.requireActive(
      currentSettings.appProfile,
      currentSettings.installationId,
    );
    assertCodeReviewInstallationPermissions(installation);
    const currentSnapshot = await this.github.getPullRequest(currentSettings, lease.review.pullRequestNumber);
    assertCurrentRevision(lease.review.revision, currentSnapshot);
    if (currentSnapshot.state !== "open" || currentSnapshot.draft) {
      await this.requireDurableCancellation(currentSettings, lease.review);
      throw new CodeReviewDeferredError();
    }
    await this.revalidateSource(
      currentSettings,
      currentSnapshot,
      source.changedFiles,
      source.evidenceFiles,
    );
    return { settings: currentSettings, snapshot: currentSnapshot };
  }

  private async requireDurableCancellation(
    settings: CodeReviewRepositorySettings,
    review: CodeReview,
  ): Promise<void> {
    let cancellationError: unknown;
    try {
      if (await cancelCodeReview({
        repository: this.repository,
        github: this.github,
        settings,
        review,
      })) {
        return;
      }
    } catch (error) {
      cancellationError = error;
    }

    let current: CodeReview | undefined;
    try {
      current = await this.repository.get(review.id);
    } catch {
      if (cancellationError !== undefined) throw cancellationError;
      throw new CodeReviewLeaseLostError("Unable to confirm durable code-review cancellation");
    }
    if (current && ["cancelling", "cancelled", "superseded"].includes(current.status)) return;
    if (cancellationError !== undefined) throw cancellationError;
    throw new CodeReviewLeaseLostError("Code-review cancellation was not durably claimed");
  }

  private async publish(
    lease: CodeReviewLease,
    publication: Awaited<ReturnType<ProcessCodeReviewAppService["preparePublication"]>>,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const worker = this.runtime.worker();
    const claim = await this.repository.claimPublication(
      lease.review.id,
      "review",
      lease.review.id,
      new Date(),
      worker.leaseDurationMs,
    );
    if (claim.status === "busy") {
      await this.deferPublication(lease, "publication_claim_busy");
      return;
    }
    let reviewUrl = claim.status === "completed" ? claim.remoteUrl : undefined;
    if (claim.status === "claimed") {
      reviewUrl = await this.publishClaimedReview(lease, publication, claim.leaseToken, abortSignal);
    }
    if (!await this.repository.complete(lease.review.id, lease.leaseToken, reviewUrl)) {
      throw new CodeReviewLeaseLostError("Code-review lease was lost before completion");
    }
  }

  private async publishClaimedReview(
    lease: CodeReviewLease,
    publication: Awaited<ReturnType<ProcessCodeReviewAppService["preparePublication"]>>,
    publicationLeaseToken: string,
    abortSignal?: AbortSignal,
  ): Promise<string | undefined> {
    try {
      throwIfAborted(abortSignal);
      if (!await this.repository.confirmReviewPublicationAuthority(
        lease.review.id,
        lease.leaseToken,
        publicationLeaseToken,
        new Date(),
      )) {
        throw new CodeReviewLeaseLostError("Code-review publication authority was lost before GitHub publication");
      }
      const result = await this.github.publishReview({
        settings: publication.settings,
        snapshot: publication.snapshot,
        reviewId: lease.review.id,
        findings: publication.findings,
        report: publication.report,
        files: publication.files,
        coverage: summarizeCoverage(publication.files),
        checkRunId: lease.review.checkRunId!,
        dryRun: this.runtime.isPublicationDryRun(),
      });
      if (this.runtime.failAfterReviewCreation()) throw new CodeReviewPublicationUncertainError();
      const completed = await this.repository.completePublication(
        lease.review.id,
        "review",
        lease.review.id,
        publicationLeaseToken,
        undefined,
        result.reviewUrl,
        lease.leaseToken,
      );
      if (!completed) {
        await this.deferPublication(lease, "publication_acknowledgement_lost");
      }
      return result.reviewUrl;
    } catch (error) {
      if (error instanceof CodeReviewDeferredError) throw error;
      if (shouldRetainCodeReviewPublicationClaim(
        error,
        lease.attemptCount,
        this.runtime.worker().maxAttempts,
      )) {
        await this.deferPublication(lease, "publication_retry_scheduled");
      }
      await this.repository.abandonPublication(
        lease.review.id,
        "review",
        lease.review.id,
        publicationLeaseToken,
        "publication_failed",
      );
      throw error;
    }
  }

  private async deferPublication(lease: CodeReviewLease, errorCode: string): Promise<never> {
    return this.deferReview(lease, errorCode);
  }

  private async deferCancellation(lease: CodeReviewLease, errorCode: string): Promise<never> {
    return this.deferReview(lease, errorCode);
  }

  private async deferReview(
    lease: CodeReviewLease,
    errorCode: string,
    resetAttemptCount = false,
  ): Promise<never> {
    const worker = this.runtime.worker();
    const deferred = await this.repository.deferReview({
      reviewId: lease.review.id,
      reviewLeaseToken: lease.leaseToken,
      errorCode,
      nextAttemptAt: resolveCodeReviewRetryAt(new Date(), lease.attemptCount, worker.pollIntervalMs),
      resetAttemptCount,
    });
    if (!deferred) throw new CodeReviewLeaseLostError("Code-review lease was lost while scheduling publication retry");
    throw new CodeReviewDeferredError();
  }

  private async handleProcessFailure(
    lease: CodeReviewLease,
    error: unknown,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    if (error instanceof CodeReviewDeferredError) return;
    if (error instanceof CodeReviewLeaseLostError || abortSignal?.aborted) throw error;
    if (lease.review.status === "failing") {
      if (lease.attemptCount < this.runtime.worker().maxAttempts) {
        try {
          await this.deferReview(lease, "failure_check_retry_scheduled");
        } catch (deferredError) {
          if (deferredError instanceof CodeReviewDeferredError) return;
          throw deferredError;
        }
      }
      const failed = await this.repository.completeFailure(
        lease.review.id,
        lease.leaseToken,
        "failure_check_unsettled",
      );
      if (!failed) throw new CodeReviewLeaseLostError("Code-review failure-settlement lease was lost");
      return;
    }
    if (!(error instanceof CodeReviewValidationError)
      && !(error instanceof CodeReviewPolicyChangedError)
      && !(error instanceof CodeReviewRevisionStaleError)
      && !(error instanceof CodeReviewWorkUnitFailedError)
      && isRetryableCodeReviewPublicationError(error)
      && lease.attemptCount < this.runtime.worker().maxAttempts) {
      try {
        await this.deferReview(lease, "processing_retry_scheduled");
      } catch (deferredError) {
        if (deferredError instanceof CodeReviewDeferredError) return;
        throw deferredError;
      }
    }
    const errorCode = resolveProcessErrorCode(error);
    if (!lease.review.checkRunId) {
      const failed = await this.repository.fail(
        lease.review.id,
        lease.leaseToken,
        errorCode,
      );
      if (!failed) throw new CodeReviewLeaseLostError("Code-review lease was lost before failure handling");
      throw error;
    }
    const failing = await this.repository.beginFailure(
      lease.review.id,
      lease.leaseToken,
      errorCode,
    );
    if (!failing) throw new CodeReviewLeaseLostError("Code-review lease was lost before failure settlement");
    throw error;
  }

  private async processFailureSettlement(lease: CodeReviewLease): Promise<void> {
    const errorCode = lease.review.errorCode ?? "processing_failed";
    if (!lease.review.checkRunId) {
      const failed = await this.repository.completeFailure(lease.review.id, lease.leaseToken);
      if (!failed) throw new CodeReviewLeaseLostError("Code-review failure-settlement lease was lost");
      return;
    }
    const settings = await this.repository.getRepositorySettings(lease.review.repositoryId);
    if (!settings) {
      throw new CodeReviewValidationError(
        "Repository settings are unavailable while completing the failed review Check",
      );
    }
    await this.github.completeCheck({
      settings,
      checkRunId: lease.review.checkRunId,
      conclusion: "action_required",
      summary: `GAIA could not complete this review. Operational category: ${errorCode}. Rerun it after the issue is resolved.`,
    });
    const failed = await this.repository.completeFailure(lease.review.id, lease.leaseToken);
    if (!failed) throw new CodeReviewLeaseLostError("Code-review failure-settlement lease was lost");
  }

  private async loadSource(
    settings: Awaited<ReturnType<CodeReviewRepository["getRepositorySettings"]>> & {},
    snapshot: GitHubPullRequestSnapshot,
    changedFiles: readonly GitHubChangedFile[],
    abortSignal?: AbortSignal,
  ): Promise<{ evidenceFiles: readonly CodeReviewEvidenceFile[]; manifest: readonly PersistedCodeReviewFile[] }> {
    const evidenceFiles: CodeReviewEvidenceFile[] = [];
    const manifest: PersistedCodeReviewFile[] = [];
    let fetchedBytes = 0;
    for (const file of changedFiles) {
      throwIfAborted(abortSignal);
      const policyExclusion = classifyCodeReviewPath(file.path, settings.policy.generatedPathPatterns);
      if (policyExclusion) {
        manifest.push(toManifest(file, false, policyExclusion));
        continue;
      }
      const remainingBytes = settings.policy.limits.maximumFetchedSourceBytes - fetchedBytes;
      const source = await this.github.readChangedFile(settings, snapshot, file, {
        maximumBytes: Math.min(settings.policy.limits.maximumFileBytes, remainingBytes),
      });
      fetchedBytes += source.sizeBytes;
      if (fetchedBytes > settings.policy.limits.maximumFetchedSourceBytes) {
        throw new CodeReviewValidationError("Fetched source exceeds the configured review limit");
      }
      if (source.exclusionReason) {
        manifest.push(toManifest(file, false, source.exclusionReason));
        continue;
      }
      if (source.sizeBytes > settings.policy.limits.maximumFileBytes) {
        throw new CodeReviewValidationError("An eligible source file exceeds the configured review limit");
      }
      if (source.binary) {
        manifest.push(toManifest(file, false, "binary"));
        continue;
      }
      if (isLfsPointer(source.headContent) || isLfsPointer(source.baseContent)) {
        manifest.push(toManifest(file, false, "lfs_pointer"));
        continue;
      }
      const evidence = Object.freeze({
        path: file.path,
        status: file.status,
        patch: file.patch,
        baseContent: source.baseContent,
        headContent: source.headContent,
        baseContentHash: source.baseContent === undefined
          ? undefined
          : computeCanonicalSourceHash(source.baseContent),
        headContentHash: source.headContent === undefined
          ? undefined
          : computeCanonicalSourceHash(source.headContent),
        patchComplete: isCompleteCodeReviewPatch(file.patch, file.additions, file.deletions),
      });
      evidenceFiles.push(evidence);
      manifest.push({
        ...toManifest(file, true),
        baseBlobSha: source.baseBlobSha,
        headBlobSha: source.headBlobSha,
        contentHash: combinedContentHash(evidence),
        sizeBytes: source.sizeBytes,
      });
    }
    return { evidenceFiles: Object.freeze(evidenceFiles), manifest: Object.freeze(manifest) };
  }

  private async revalidateSource(
    settings: Awaited<ReturnType<CodeReviewRepository["getRepositorySettings"]>> & {},
    snapshot: GitHubPullRequestSnapshot,
    changedFiles: readonly GitHubChangedFile[],
    evidenceFiles: readonly CodeReviewEvidenceFile[],
  ): Promise<void> {
    const evidenceByPath = new Map(evidenceFiles.map(file => [file.path, file]));
    for (const changedFile of changedFiles) {
      const expected = evidenceByPath.get(changedFile.path);
      if (!expected) continue;
      const current = await this.github.readChangedFile(settings, snapshot, changedFile);
      const baseHash = current.baseContent === undefined ? undefined : computeCanonicalSourceHash(current.baseContent);
      const headHash = current.headContent === undefined ? undefined : computeCanonicalSourceHash(current.headContent);
      if (baseHash !== expected.baseContentHash || headHash !== expected.headContentHash) {
        throw new CodeReviewRevisionStaleError("Canonical source changed during review");
      }
    }
  }

  private async verifyBlockingFindings(
    request: CodeReviewAgentRequest,
    findings: readonly ProposedCodeReviewFinding[],
    mode: "advisory" | "blocking",
    verifier: "required-for-blocking" | "always" | "disabled",
  ): Promise<readonly ProposedCodeReviewFinding[]> {
    if (verifier === "disabled" || (mode === "advisory" && verifier !== "always")) return findings;
    const accepted: ProposedCodeReviewFinding[] = [];
    for (const finding of findings) {
      const needsVerification = verifier === "always"
        || (mode === "blocking" && (finding.severity === "critical" || finding.severity === "high"));
      if (!needsVerification || await this.agent.verify(request, finding)) accepted.push(finding);
    }
    return Object.freeze(accepted);
  }
}

class CodeReviewDeferredError extends Error {
  constructor() {
    super("Code review was deferred for retry");
    this.name = "CodeReviewDeferredError";
  }
}

class CodeReviewPublicationUncertainError extends Error {
  readonly code = "EGAIA_CODE_REVIEW_PUBLICATION_UNCERTAIN";

  constructor() {
    super("Code-review publication acknowledgement was interrupted");
    this.name = "CodeReviewPublicationUncertainError";
  }
}

export function resolveCodeReviewRetryAt(
  now: Date,
  attemptCount: number,
  pollIntervalMs: number,
): Date {
  const baseDelayMs = Math.max(1_000, pollIntervalMs);
  const exponent = Math.max(0, attemptCount - 1);
  const delayMs = Math.min(60_000, baseDelayMs * (2 ** exponent));
  return new Date(now.getTime() + delayMs);
}

export function isRetryableCodeReviewPublicationError(error: unknown): boolean {
  return isRetryableCodeReviewOperationError(error);
}

export function shouldRetainCodeReviewPublicationClaim(
  error: unknown,
  attemptCount: number,
  maximumAttempts: number,
): boolean {
  return attemptCount < maximumAttempts && isRetryableCodeReviewPublicationError(error);
}

class CodeReviewWorkUnitFailedError extends Error {
  constructor(
    readonly errorCode: string,
    cause: unknown,
  ) {
    super("Code-review work unit exhausted its retry policy", { cause });
    this.name = "CodeReviewWorkUnitFailedError";
  }
}

function isRetryableCodeReviewOperationError(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== "object") return false;
  if (seen.has(error)) return false;
  seen.add(error);
  const candidate = error as {
    readonly name?: unknown;
    readonly code?: unknown;
    readonly status?: unknown;
    readonly cause?: unknown;
    readonly response?: { readonly headers?: Readonly<Record<string, unknown>> };
  };
  const status = typeof candidate.status === "number" ? candidate.status : undefined;
  if (candidate.name === "CodeReviewPublicationUncertainError"
    && candidate.code === "EGAIA_CODE_REVIEW_PUBLICATION_UNCERTAIN") {
    return true;
  }
  if (status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500)) {
    return true;
  }
  const headers = candidate.response?.headers;
  if (status === 403 && (headers?.["retry-after"] !== undefined || headers?.["x-ratelimit-remaining"] === "0")) {
    return true;
  }
  const retryableCode = typeof candidate.code === "string" && [
    "40001",
    "40P01",
    "ECONNRESET",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ETIMEDOUT",
    "EGAIA_LLM_RESPONSE_INCOMPLETE",
    "SQLITE_BUSY",
    "SQLITE_LOCKED",
  ].includes(candidate.code);
  return retryableCode || isRetryableCodeReviewOperationError(candidate.cause, seen);
}

function assertCurrentRevision(
  revision: { baseRevision: string; headRevision: string; mergeBaseRevision: string },
  snapshot: GitHubPullRequestSnapshot,
): void {
  if (revision.baseRevision !== snapshot.baseRevision
    || revision.headRevision !== snapshot.headRevision
    || revision.mergeBaseRevision !== snapshot.mergeBaseRevision) {
    throw new CodeReviewRevisionStaleError("Pull-request revision changed during review");
  }
}

function resolveProcessErrorCode(error: unknown): string {
  if (error instanceof CodeReviewPolicyChangedError) return "policy_changed";
  if (error instanceof CodeReviewRevisionStaleError) return "stale_revision";
  if (error instanceof CodeReviewValidationError) return "validation_failed";
  if (error instanceof CodeReviewWorkUnitFailedError) return error.errorCode;
  if (error instanceof CodeReviewAgentOutputError) return resolveAgentOutputErrorCode(error, "invalid");
  if (isRetryableCodeReviewOperationError(error)) return "provider_unavailable";
  return "processing_failed";
}

function resolveTerminalWorkUnitErrorCode(error: unknown): string {
  if (error instanceof CodeReviewAgentOutputError) return resolveAgentOutputErrorCode(error, "invalid");
  if (isRetryableCodeReviewOperationError(error)) return "provider_unavailable";
  return "processing_failed";
}

function resolveAgentOutputErrorCode(
  error: CodeReviewAgentOutputError,
  suffix: "invalid" | "retry_scheduled",
): string {
  const semanticCode = error.category === "semantic" ? error.semanticValidationCode : "unspecified";
  return semanticCode === "unspecified"
    ? `agent_output_${error.category}_${suffix}`
    : `agent_output_${error.category}_${semanticCode}_${suffix}`;
}

function assertCurrentPolicy(
  expectedHash: string,
  policy: CodeReviewPolicy,
  promptBundleHash: string,
  executionServiceUserId: string,
): void {
  if (computeEffectiveCodeReviewPolicyHash(
    policy,
    promptBundleHash,
    executionServiceUserId,
  ) !== expectedHash) {
    throw new CodeReviewPolicyChangedError("Code-review policy changed during processing");
  }
}

function enforceManifestLimits(
  files: readonly GitHubChangedFile[],
  maximumFiles: number,
  maximumChangedLines: number,
): void {
  if (files.length > maximumFiles) throw new CodeReviewValidationError("Changed-file limit exceeded");
  const lines = files.reduce((total, file) => total + file.additions + file.deletions, 0);
  if (lines > maximumChangedLines) throw new CodeReviewValidationError("Changed-line limit exceeded");
}

function isLfsPointer(content: string | undefined): boolean {
  return content?.startsWith("version https://git-lfs.github.com/spec/v1\n") ?? false;
}

function combinedContentHash(file: CodeReviewEvidenceFile): string {
  return createHash("sha256")
    .update(file.baseContentHash ?? "", "utf8")
    .update("\0")
    .update(file.headContentHash ?? "", "utf8")
    .digest("hex");
}

function toManifest(
  file: GitHubChangedFile,
  eligible: boolean,
  exclusionReason?: string,
): PersistedCodeReviewFile {
  return {
    path: file.path,
    previousPath: file.previousPath,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    patch: file.patch,
    eligible,
    exclusionReason,
  };
}

function summarizeCoverage(files: readonly PersistedCodeReviewFile[]) {
  const excludedFileCounts: Record<string, number> = {};
  for (const file of files) {
    if (!file.eligible) {
      const reason = file.exclusionReason ?? "policy";
      excludedFileCounts[reason] = (excludedFileCounts[reason] ?? 0) + 1;
    }
  }
  return Object.freeze({
    changedFileCount: files.length,
    eligibleFileCount: files.filter(file => file.eligible).length,
    reviewedFileCount: files.filter(file => file.eligible && file.reviewedAt && file.summary).length,
    excludedFileCounts: Object.freeze(excludedFileCounts),
  });
}

function toFileSummary(
  summary: { readonly path: string; readonly summary: string },
  files: readonly CodeReviewEvidenceFile[],
): CodeReviewFileSummary {
  const file = files.find(candidate => candidate.path === summary.path);
  if (!file) throw new CodeReviewValidationError("File summary does not belong to its work unit");
  const instructions = file.repositoryInstructions ?? [];
  return Object.freeze({
    ...summary,
    instructionPaths: Object.freeze(instructions.map(item => item.path)),
    instructionBundleHash: computeInstructionBundleHash(instructions),
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error("Code review was cancelled");
}

async function requireTransition(
  repository: CodeReviewRepository,
  reviewId: string,
  leaseToken: string,
  status: "loading_source" | "reviewing" | "validating" | "publishing",
): Promise<void> {
  if (!await repository.transition(reviewId, leaseToken, status)) {
    throw new CodeReviewLeaseLostError("Code-review lease was lost");
  }
}

function validateAgentWorkUnitResult(input: {
  readonly result: Awaited<ReturnType<CodeReviewAgent["review"]>>;
  readonly files: readonly CodeReviewEvidenceFile[];
  readonly maximumFindings: number;
  readonly maximumSuggestionLines: number;
  readonly maximumSuggestionBytes: number;
}): {
  readonly fileSummaries: readonly { path: string; summary: string }[];
  readonly unitSummary: ReturnType<typeof validateCodeReviewWorkUnitSummary>;
  readonly validated: readonly ProposedCodeReviewFinding[];
} {
  try {
    return {
      fileSummaries: validateCodeReviewFileSummaries(
        input.result.files,
        input.files.map(file => file.path),
      ),
      unitSummary: validateCodeReviewWorkUnitSummary({
        overview: input.result.unitOverview,
        changes: input.result.unitChanges,
      }),
      validated: validateCodeReviewFindings(
        input.result.findings,
        input.files,
        input.maximumFindings,
        input.maximumSuggestionLines,
        input.maximumSuggestionBytes,
      ),
    };
  } catch (error) {
    throw new CodeReviewAgentOutputError(
      "semantic",
      error,
      resolveCodeReviewSemanticValidationCode(error),
    );
  }
}

async function requireCancellationCompletion(
  repository: CodeReviewRepository,
  lease: CodeReviewLease,
  errorCode?: string,
): Promise<void> {
  if (!await repository.completeCancellation(lease.review.id, lease.leaseToken, errorCode)) {
    throw new CodeReviewLeaseLostError("Code-review cancellation lease was lost");
  }
}
