import { randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { SharedTypes } from "../../../../../shared/di/types.js";
import {
  TERMINAL_CODE_REVIEW_STATUSES,
  type CodeReview,
  type CodeReviewReport,
  type CodeReviewStatus,
} from "../../../domain/models/CodeReview.js";
import {
  assertValidCodeReviewPolicy,
  computeCodeReviewPolicyHash,
  type CodeReviewPolicy,
} from "../../../domain/models/CodeReviewPolicy.js";
import {
  computeCodeReviewFindingFingerprint,
  type ProposedCodeReviewFinding,
} from "../../../domain/models/CodeReviewFinding.js";
import { CodeReviewLeaseLostError } from "../../../domain/models/CodeReviewErrors.js";
import type {
  CodeReviewLease,
  CodeReviewPublicationClaim,
  CodeReviewRepository,
  CodeReviewRepositorySettings,
  CodeReviewWorkUnitLease,
  CreateOrRecoverCheckRerunInput,
  CreateOrRecoverCodeReviewInput,
  CreateOrRecoverTriggeredCodeReviewInput,
  PersistedCodeReviewFile,
  PersistedCodeReviewWorkUnit,
} from "../../../domain/ports/CodeReviewRepository.js";

interface CodeReviewRow {
  id: string;
  provider: "github";
  repositoryId: string;
  pullRequestNumber: number;
  baseRevision: string;
  headRevision: string;
  mergeBaseRevision: string;
  effectivePolicyHash: string;
  reviewGeneration: number;
  status: CodeReviewStatus;
  coverageStatus: "complete" | "partial";
  mode: "advisory" | "blocking";
  model: string;
  attemptCount: number;
  checkRunId?: string | null;
  reviewUrl?: string | null;
  errorCode?: string | null;
  supersededByReviewId?: string | null;
  reportOverview?: string | null;
  reportChangesJson?: string | null;
  reportVersion?: number | null;
  reportGeneratedAt?: Date | string | null;
  createdAt: Date | string;
  startedAt?: Date | string | null;
  completedAt?: Date | string | null;
  updatedAt: Date | string;
  leaseToken?: string | null;
}

interface TriggerDeliveryRow {
  jtiHash: string;
  repositoryId: string;
  workflowRunId: string;
  workflowRunAttempt: number;
  reviewId: string;
}

@injectable()
export class KnexCodeReviewRepository implements CodeReviewRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async getRepositorySettings(repositoryId: string): Promise<CodeReviewRepositorySettings | undefined> {
    const row = await this.knex("code_review_repository_settings").where({ repositoryId }).first();
    return row ? mapSettings(row) : undefined;
  }

  async listRepositorySettings(): Promise<readonly CodeReviewRepositorySettings[]> {
    const rows = await this.knex("code_review_repository_settings")
      .orderBy("owner", "asc")
      .orderBy("name", "asc");
    return rows.map(mapSettings);
  }

  async saveRepositorySettings(settings: CodeReviewRepositorySettings, configuredByUserId: string): Promise<void> {
    const policyHash = computeCodeReviewPolicyHash(settings.policy);
    const row = {
      repositoryId: settings.repositoryId,
      provider: "github",
      owner: settings.owner,
      name: settings.name,
      appProfile: settings.appProfile,
      providerInstallationId: settings.installationId,
      enabled: settings.enabled,
      mode: settings.policy.mode,
      model: settings.policy.model,
      policyVersion: settings.policy.version,
      policyJson: JSON.stringify(settings.policy),
      policyHash,
      executionServiceUserId: settings.executionServiceUserId,
      configuredByUserId,
      updatedAt: this.knex.fn.now(),
    };
    await this.knex("code_review_repository_settings")
      .insert({ ...row, createdAt: this.knex.fn.now() })
      .onConflict("repositoryId")
      .merge(row);
  }

  async createOrRecover(input: CreateOrRecoverCodeReviewInput): Promise<CodeReview> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.createOrRecoverOnce(input);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        lastError = error;
      }
    }
    throw new Error("Could not resolve a concurrent code-review request", { cause: lastError });
  }

  async createOrRecoverFromTrigger(input: CreateOrRecoverTriggeredCodeReviewInput): Promise<CodeReview> {
    if (input.trigger.repositoryId !== input.repository.repositoryId) {
      throw new Error("Code-review trigger repository does not match the configured repository");
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.knex.transaction(async trx => {
          const candidates = await trx<TriggerDeliveryRow>("code_review_trigger_deliveries")
            .where({ jtiHash: input.trigger.jtiHash })
            .orWhere({
              repositoryId: input.trigger.repositoryId,
              workflowRunId: input.trigger.runId,
              workflowRunAttempt: input.trigger.runAttempt,
            });
          const existing = resolveMatchingTriggerDelivery(candidates, input);
          if (existing) {
            const review = await trx<CodeReviewRow>("code_reviews").where({ id: existing.reviewId }).first();
            if (!review) throw new Error("Code-review trigger target is missing");
            assertMatchingTriggeredReview(review, input);
            return mapReview(review);
          }
          const review = await this.createOrRecoverWithinTransaction(trx, input);
          await trx("code_review_trigger_deliveries").insert({
            id: randomUUID(),
            jtiHash: input.trigger.jtiHash,
            repositoryId: input.trigger.repositoryId,
            workflowRunId: input.trigger.runId,
            workflowRunAttempt: input.trigger.runAttempt,
            expiresAt: input.trigger.expiresAt,
            reviewId: review.id,
            createdAt: trx.fn.now(),
          });
          return review;
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        lastError = error;
      }
    }
    throw new Error("Could not resolve a concurrent code-review trigger", { cause: lastError });
  }

  async createOrRecoverCheckRerun(input: CreateOrRecoverCheckRerunInput): Promise<CodeReview> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.createOrRecoverCheckRerunOnce(input);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        lastError = error;
      }
    }
    throw new Error("Could not resolve a concurrent code-review Check rerun", { cause: lastError });
  }

  private async createOrRecoverCheckRerunOnce(input: CreateOrRecoverCheckRerunInput): Promise<CodeReview> {
    return await this.knex.transaction(async trx => {
      await lockReviewCreationScope(trx, input.repository.repositoryId);
      const findExistingTarget = async (): Promise<CodeReview | undefined> => {
        const byDelivery = await trx("code_review_webhook_deliveries")
          .where({ deliveryIdHash: input.deliveryIdHash })
          .first();
        const bySource = await trx("code_review_webhook_deliveries")
          .where({ sourceReviewId: input.sourceReviewId })
          .first();
        if (byDelivery && bySource && String(byDelivery.id) !== String(bySource.id)) {
          throw new Error("Code-review webhook delivery identities conflict");
        }
        const delivery = byDelivery ?? bySource;
        if (!delivery) return undefined;
        if (String(delivery.sourceReviewId) !== input.sourceReviewId) {
          throw new Error("Code-review webhook delivery belongs to another source Check");
        }
        const row = await trx<CodeReviewRow>("code_reviews").where({ id: delivery.targetReviewId }).first();
        if (!row) throw new Error("Code-review webhook rerun target is missing");
        return mapReview(row);
      };

      const existingTarget = await findExistingTarget();
      if (existingTarget) return existingTarget;
      let sourceQuery = trx<CodeReviewRow>("code_reviews").where({ id: input.sourceReviewId });
      if (isPostgres(trx)) sourceQuery = sourceQuery.forUpdate();
      const source = await sourceQuery.first();
      if (!source) throw new Error("Code-review webhook source was not found");
      if (String(source.repositoryId) !== input.repository.repositoryId
        || Number(source.pullRequestNumber) !== input.pullRequestNumber) {
        throw new Error("Code-review webhook source does not match the target repository and pull request");
      }
      const concurrentTarget = await findExistingTarget();
      if (concurrentTarget) return concurrentTarget;

      const canonical = {
        provider: "github",
        repositoryId: input.repository.repositoryId,
        pullRequestNumber: input.pullRequestNumber,
        baseRevision: input.baseRevision,
        headRevision: input.headRevision,
        mergeBaseRevision: input.mergeBaseRevision,
        effectivePolicyHash: input.policyHash,
      };
      let latestQuery = trx<CodeReviewRow>("code_reviews")
        .where(canonical)
        .orderBy("reviewGeneration", "desc");
      if (isPostgres(trx)) latestQuery = latestQuery.forUpdate();
      const latest = await latestQuery.first();

      const targetId = randomUUID();
      await trx("code_reviews").insert({
        id: targetId,
        ...canonical,
        reviewGeneration: latest ? latest.reviewGeneration + 1 : 1,
        status: "queued",
        coverageStatus: "partial",
        mode: input.repository.policy.mode,
        model: input.repository.policy.model,
        createdAt: trx.fn.now(),
        updatedAt: trx.fn.now(),
      });
      await supersedeActiveReviews(
        trx,
        input.repository.repositoryId,
        input.pullRequestNumber,
        targetId,
      );
      await insertWebhookDelivery(trx, input, targetId);
      const created = await trx<CodeReviewRow>("code_reviews").where({ id: targetId }).first();
      if (!created) throw new Error("Failed to persist code-review webhook rerun");
      return mapReview(created);
    });
  }

  private async createOrRecoverOnce(input: CreateOrRecoverCodeReviewInput): Promise<CodeReview> {
    return await this.knex.transaction(trx => this.createOrRecoverWithinTransaction(trx, input));
  }

  private async createOrRecoverWithinTransaction(
    trx: Knex.Transaction,
    input: CreateOrRecoverCodeReviewInput,
  ): Promise<CodeReview> {
    await lockReviewCreationScope(trx, input.repository.repositoryId);
    const canonical = {
      provider: "github",
      repositoryId: input.repository.repositoryId,
      pullRequestNumber: input.pullRequestNumber,
      baseRevision: input.baseRevision,
      headRevision: input.headRevision,
      mergeBaseRevision: input.mergeBaseRevision,
      effectivePolicyHash: input.policyHash,
    };
    const existing = await trx<CodeReviewRow>("code_reviews")
      .where(canonical)
      .orderBy("reviewGeneration", "desc")
      .first();
    if (existing && !input.rerun) {
      if (existing.status === "failed") {
        await supersedeActiveReviews(
          trx,
          input.repository.repositoryId,
          input.pullRequestNumber,
          existing.id,
        );
        await trx("code_reviews").where({ id: existing.id }).update({
          status: "queued",
          attemptCount: 0,
          errorCode: null,
          completedAt: null,
          nextAttemptAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: trx.fn.now(),
        });
        await trx("code_review_work_units")
          .where({ reviewId: existing.id, status: "failed" })
          .update({
            status: "pending",
            attemptCount: 0,
            errorCode: null,
            nextAttemptAt: null,
            leaseToken: null,
            leaseExpiresAt: null,
            updatedAt: trx.fn.now(),
          });
        const recovered = await trx<CodeReviewRow>("code_reviews").where({ id: existing.id }).first();
        if (!recovered) throw new Error("Failed to recover code review");
        return mapReview(recovered);
      }
      return mapReview(existing);
    }

    const reviewGeneration = existing ? existing.reviewGeneration + 1 : 1;
    const id = randomUUID();
    await trx("code_reviews").insert({
      id,
      ...canonical,
      reviewGeneration,
      status: "queued",
      coverageStatus: "partial",
      mode: input.repository.policy.mode,
      model: input.repository.policy.model,
      createdAt: trx.fn.now(),
      updatedAt: trx.fn.now(),
    });
    await supersedeActiveReviews(
      trx,
      input.repository.repositoryId,
      input.pullRequestNumber,
      id,
    );
    const created = await trx<CodeReviewRow>("code_reviews").where({ id }).first();
    if (!created) throw new Error("Failed to persist code review");
    return mapReview(created);
  }

  async setCheckRun(reviewId: string, checkRunId: string): Promise<void> {
    await this.knex("code_reviews").where({ id: reviewId }).update({
      checkRunId,
      updatedAt: this.knex.fn.now(),
    });
  }

  async claimPublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    now: Date,
    leaseDurationMs: number,
  ): Promise<CodeReviewPublicationClaim> {
    return this.knex.transaction(async trx => {
      await trx("code_review_publications").insert({
        id: randomUUID(),
        reviewId,
        kind,
        idempotencyKey,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      }).onConflict(["reviewId", "kind", "idempotencyKey"]).ignore();
      let query = trx("code_review_publications").where({ reviewId, kind, idempotencyKey });
      if (isPostgres(trx)) query = query.forUpdate();
      const row = await query.first();
      if (!row) throw new Error("Code-review publication intent was not persisted");
      if (row.status === "completed") {
        return Object.freeze({
          status: "completed" as const,
          remoteId: row.remoteId ? String(row.remoteId) : undefined,
          remoteUrl: row.remoteUrl ? String(row.remoteUrl) : undefined,
        });
      }
      if (row.leaseExpiresAt && new Date(row.leaseExpiresAt).getTime() > now.getTime()) {
        return Object.freeze({ status: "busy" as const });
      }
      const leaseToken = randomUUID();
      const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
      const updated = await trx("code_review_publications")
        .where({ id: row.id })
        .whereNot({ status: "completed" })
        .where(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .update({
          status: "processing",
          leaseToken,
          leaseExpiresAt,
          attemptCount: trx.raw("?? + 1", ["attemptCount"]),
          errorCode: null,
          updatedAt: now,
        });
      return updated === 1
        ? Object.freeze({ status: "claimed" as const, leaseToken })
        : Object.freeze({ status: "busy" as const });
    });
  }

  async completePublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    leaseToken: string,
    remoteId?: string,
    remoteUrl?: string,
    reviewLeaseToken?: string,
  ): Promise<boolean> {
    return this.knex.transaction(async trx => {
      if (reviewLeaseToken) {
        const review = await trx("code_reviews")
          .where({ id: reviewId, leaseToken: reviewLeaseToken, status: "publishing" })
          .first();
        if (!review) return false;
      }
      const updated = await trx("code_review_publications")
        .where({ reviewId, kind, idempotencyKey, leaseToken, status: "processing" })
        .update({
          status: "completed",
          remoteId: remoteId ?? null,
          remoteUrl: remoteUrl ?? null,
          leaseToken: null,
          leaseExpiresAt: null,
          errorCode: null,
          updatedAt: trx.fn.now(),
        });
      return updated === 1;
    });
  }

  async confirmReviewPublicationAuthority(
    reviewId: string,
    reviewLeaseToken: string,
    publicationLeaseToken: string,
    now: Date,
  ): Promise<boolean> {
    const authority = await this.knex("code_reviews as reviews")
      .innerJoin("code_review_publications as publications", "publications.reviewId", "reviews.id")
      .where({
        "reviews.id": reviewId,
        "reviews.leaseToken": reviewLeaseToken,
        "reviews.status": "publishing",
        "publications.kind": "review",
        "publications.idempotencyKey": reviewId,
        "publications.status": "processing",
        "publications.leaseToken": publicationLeaseToken,
      })
      .where("reviews.leaseExpiresAt", ">", now)
      .where("publications.leaseExpiresAt", ">", now)
      .first("reviews.id");
    return Boolean(authority);
  }

  async abandonPublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    leaseToken: string,
    errorCode: string,
  ): Promise<boolean> {
    const updated = await this.knex("code_review_publications")
      .where({ reviewId, kind, idempotencyKey, leaseToken })
      .whereNot({ status: "completed" })
      .update({
        status: "pending",
        leaseToken: null,
        leaseExpiresAt: null,
        errorCode,
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async leaseNext(now: Date, leaseDurationMs: number, maxAttempts: number): Promise<CodeReviewLease | undefined> {
    return this.knex.transaction(async trx => {
      let query = trx<CodeReviewRow>("code_reviews")
        .whereIn("status", [
          "queued",
          "loading_source",
          "reviewing",
          "validating",
          "publishing",
          "cancelling",
          "failing",
        ])
        .whereNotNull("checkRunId")
        .where("attemptCount", "<", maxAttempts)
        .where(builder => builder.whereNull("nextAttemptAt").orWhere("nextAttemptAt", "<=", now))
        .where(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .orderBy("createdAt", "asc")
        .orderBy("id", "asc");
      if (isPostgres(trx)) query = query.forUpdate().skipLocked();
      const row = await query.first();
      if (!row) return undefined;
      const leaseToken = randomUUID();
      const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
      const updated = await trx("code_reviews")
        .where({ id: row.id })
        .where(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .update({
          leaseToken,
          leaseExpiresAt,
          attemptCount: trx.raw("?? + 1", ["attemptCount"]),
          nextAttemptAt: null,
          errorCode: row.status === "failing" ? row.errorCode : null,
          startedAt: row.status === "queued" ? now : undefined,
          updatedAt: now,
        });
      if (updated !== 1) return undefined;
      const leased = await trx<CodeReviewRow>("code_reviews").where({ id: row.id }).first();
      return leased ? Object.freeze({
        review: mapReview(leased),
        leaseToken,
        attemptCount: Number(leased.attemptCount),
        leaseExpiresAt,
      }) : undefined;
    });
  }

  async heartbeat(reviewId: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken })
      .andWhere("leaseExpiresAt", ">", databaseLeaseTime(this.knex))
      .update({
        leaseExpiresAt,
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async transition(
    reviewId: string,
    leaseToken: string | undefined,
    status: CodeReviewStatus,
    now: Date = new Date(),
  ): Promise<boolean> {
    const query = this.knex("code_reviews").where({ id: reviewId });
    if (leaseToken) {
      query.andWhere({ leaseToken }).andWhere("leaseExpiresAt", ">", now);
    }
    const updated = await query.update({ status, updatedAt: now });
    return updated === 1;
  }

  async replaceSourceManifest(
    reviewId: string,
    reviewLeaseToken: string,
    files: readonly PersistedCodeReviewFile[],
  ): Promise<void> {
    await this.knex.transaction(async trx => {
      await requireReviewLease(trx, reviewId, reviewLeaseToken, "loading_source");
      const existingRows = await trx("code_review_files").where({ reviewId });
      const manifestChanged = !sourceManifestMatches(existingRows, files);
      if (manifestChanged) {
        await trx("code_review_findings").where({ reviewId }).delete();
        await trx("code_review_work_units").where({ reviewId }).delete();
        await trx("code_reviews").where({ id: reviewId }).update({
          coverageStatus: "partial",
          reportOverview: null,
          reportChangesJson: null,
          reportVersion: null,
          reportGeneratedAt: null,
          updatedAt: trx.fn.now(),
        });
      }
      const existingByPath = new Map(existingRows.map(row => [String(row.path), row]));
      await trx("code_review_files").where({ reviewId }).delete();
      if (files.length === 0) return;
      await trx("code_review_files").insert(files.map((file, ordinal) => {
        const existing = existingByPath.get(file.path);
        const instructionPathsJson = JSON.stringify(file.instructionPaths ?? []);
        const instructionBundleHash = file.instructionBundleHash ?? null;
        const preserveReview = !manifestChanged
          && existing
          && String(existing.contentHash ?? "") === String(file.contentHash ?? "")
          && Boolean(existing.eligible) === file.eligible
          && String(existing.instructionPathsJson ?? "[]") === instructionPathsJson
          && String(existing.instructionBundleHash ?? "") === String(instructionBundleHash ?? "");
        return ({
        id: randomUUID(),
        reviewId,
        ordinal,
        path: file.path,
        previousPath: file.previousPath ?? null,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        baseBlobSha: file.baseBlobSha ?? null,
        headBlobSha: file.headBlobSha ?? null,
        patch: file.patch ?? null,
        eligible: file.eligible,
        exclusionReason: file.exclusionReason ?? null,
        contentHash: file.contentHash ?? null,
        sizeBytes: file.sizeBytes ?? null,
        reviewedAt: preserveReview ? existing.reviewedAt ?? null : null,
        reviewSummary: preserveReview ? existing.reviewSummary ?? null : null,
        instructionPathsJson,
        instructionBundleHash,
        createdAt: trx.fn.now(),
      }); }));
    });
  }

  async createWorkUnits(
    reviewId: string,
    reviewLeaseToken: string,
    units: readonly PersistedCodeReviewWorkUnit[],
  ): Promise<void> {
    if (units.length === 0) return;
    await this.knex.transaction(async trx => {
      await requireReviewLease(trx, reviewId, reviewLeaseToken, "loading_source");
      await trx("code_review_work_units")
        .insert(units.map(unit => ({
          id: unit.id,
          reviewId,
          ordinal: unit.ordinal,
          filePathsJson: JSON.stringify(unit.filePaths),
          status: unit.status,
          createdAt: trx.fn.now(),
          updatedAt: trx.fn.now(),
        })))
        .onConflict(["reviewId", "ordinal"])
        .ignore();
    });
  }

  async listWorkUnits(reviewId: string): Promise<readonly PersistedCodeReviewWorkUnit[]> {
    const rows = await this.knex("code_review_work_units")
      .where({ reviewId })
      .orderBy("ordinal", "asc");
    return rows.map(row => Object.freeze({
      id: String(row.id),
      ordinal: Number(row.ordinal),
      filePaths: Object.freeze(JSON.parse(String(row.filePathsJson)) as string[]),
      status: row.status as PersistedCodeReviewWorkUnit["status"],
      summary: row.overview && row.changesJson ? Object.freeze({
        overview: String(row.overview),
        changes: Object.freeze(JSON.parse(String(row.changesJson)) as string[]),
      }) : undefined,
    }));
  }

  async leaseWorkUnit(
    reviewId: string,
    workUnitId: string,
    reviewLeaseToken: string,
    now: Date,
    leaseDurationMs: number,
    maxAttempts: number,
  ): Promise<CodeReviewWorkUnitLease | undefined> {
    return this.knex.transaction(async trx => {
      const parent = await trx("code_reviews")
        .where({ id: reviewId, leaseToken: reviewLeaseToken })
        .where("leaseExpiresAt", ">", now)
        .first();
      if (!parent) return undefined;
      const row = await trx("code_review_work_units")
        .where({ id: workUnitId, reviewId })
        .whereIn("status", ["pending", "processing"])
        .where("attemptCount", "<", maxAttempts)
        .where(builder => builder.whereNull("nextAttemptAt").orWhere("nextAttemptAt", "<=", now))
        .where(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .first();
      if (!row) return undefined;
      const leaseToken = randomUUID();
      const updated = await trx("code_review_work_units")
        .where({ id: workUnitId, reviewId })
        .whereIn("status", ["pending", "processing"])
        .where("attemptCount", "<", maxAttempts)
        .where(builder => builder.whereNull("nextAttemptAt").orWhere("nextAttemptAt", "<=", now))
        .where(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .update({
          status: "processing",
          leaseToken,
          leaseExpiresAt: new Date(now.getTime() + leaseDurationMs),
          attemptCount: trx.raw("?? + 1", ["attemptCount"]),
          nextAttemptAt: null,
          errorCode: null,
          updatedAt: now,
        });
      if (updated !== 1) return undefined;
      const leased = await trx("code_review_work_units")
        .where({ id: workUnitId, reviewId, leaseToken })
        .first();
      if (!leased) return undefined;
      return Object.freeze({
        workUnit: Object.freeze({
          id: String(leased.id),
          ordinal: Number(leased.ordinal),
          filePaths: Object.freeze(JSON.parse(String(leased.filePathsJson)) as string[]),
          status: "processing" as const,
        }),
        leaseToken,
        attemptCount: Number(leased.attemptCount),
      });
    });
  }

  async saveWorkUnitResult(
    reviewId: string,
    reviewLeaseToken: string,
    workUnitId: string,
    workUnitLeaseToken: string,
    findings: readonly ProposedCodeReviewFinding[],
    fileSummaries: readonly import("../../../domain/models/CodeReviewResult.js").CodeReviewFileSummary[],
    summary: import("../../../domain/models/CodeReviewResult.js").CodeReviewWorkUnitSummary,
  ): Promise<number> {
    return this.knex.transaction(async trx => {
      await requireActiveReviewLease(trx, reviewId, reviewLeaseToken);
      const completed = await trx("code_review_work_units")
        .where({ id: workUnitId, reviewId, leaseToken: workUnitLeaseToken, status: "processing" })
        .where("leaseExpiresAt", ">", new Date())
        .update({
          status: "completed",
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          errorCode: null,
          overview: summary.overview,
          changesJson: JSON.stringify(summary.changes),
          updatedAt: trx.fn.now(),
        });
      if (completed !== 1) throw new Error("Code-review work-unit lease was lost");
      for (const file of fileSummaries) {
        const updated = await trx("code_review_files")
          .where({ reviewId, path: file.path, eligible: true })
          .update({
            reviewedAt: trx.fn.now(),
            reviewSummary: file.summary,
            instructionPathsJson: JSON.stringify(file.instructionPaths),
            instructionBundleHash: file.instructionBundleHash,
          });
        if (updated !== 1) throw new Error("Code-review file summary target is unavailable");
      }
      for (const finding of findings) {
        const fingerprint = computeCodeReviewFindingFingerprint(reviewId, finding);
        await trx("code_review_findings").insert({
          id: randomUUID(),
          reviewId,
          workUnitId,
          fingerprint,
          severity: finding.severity,
          origin: finding.origin,
          title: finding.title,
          explanation: finding.explanation,
          confidence: finding.confidence,
          locationJson: JSON.stringify(finding.location),
          evidenceJson: JSON.stringify(finding.evidence),
          suggestionJson: finding.suggestion ? JSON.stringify(finding.suggestion) : null,
          verified: false,
          validationStatus: "accepted",
          createdAt: trx.fn.now(),
          updatedAt: trx.fn.now(),
        }).onConflict(["reviewId", "fingerprint"]).ignore();
      }
      const count = await trx("code_review_findings").where({ reviewId }).count<{ count: string | number }>({ count: "*" }).first();
      return Number(count?.count ?? 0);
    });
  }

  async failWorkUnit(
    reviewId: string,
    workUnitId: string,
    workUnitLeaseToken: string,
    errorCode: string,
  ): Promise<void> {
    await this.knex("code_review_work_units")
      .where({ id: workUnitId, reviewId, leaseToken: workUnitLeaseToken })
      .update({
        status: "failed",
        leaseToken: null,
        leaseExpiresAt: null,
        errorCode,
        updatedAt: this.knex.fn.now(),
      });
  }

  async deferWorkUnit(input: {
    readonly reviewId: string;
    readonly workUnitId: string;
    readonly reviewLeaseToken: string;
    readonly workUnitLeaseToken: string;
    readonly errorCode: string;
    readonly nextAttemptAt: Date;
  }): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const deferred = await trx("code_review_work_units")
        .where({
          id: input.workUnitId,
          reviewId: input.reviewId,
          leaseToken: input.workUnitLeaseToken,
          status: "processing",
        })
        .update({
          status: "pending",
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: input.nextAttemptAt,
          errorCode: input.errorCode,
          updatedAt: trx.fn.now(),
        });
      if (deferred !== 1) return false;
      const released = await trx("code_reviews")
        .where({ id: input.reviewId, leaseToken: input.reviewLeaseToken })
        .update({
          status: "reviewing",
          leaseToken: null,
          leaseExpiresAt: null,
          attemptCount: 0,
          nextAttemptAt: input.nextAttemptAt,
          errorCode: "work_unit_retry_scheduled",
          updatedAt: trx.fn.now(),
        });
      if (released !== 1) throw new Error("Code-review lease was lost while deferring a work unit");
      return true;
    });
  }

  async deferReview(input: {
    readonly reviewId: string;
    readonly reviewLeaseToken: string;
    readonly errorCode: string;
    readonly nextAttemptAt: Date;
    readonly resetAttemptCount?: boolean;
  }): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: input.reviewId, leaseToken: input.reviewLeaseToken })
      .whereNotIn("status", ["completed", "failed", "cancelled", "superseded"])
      .update({
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: input.nextAttemptAt,
        errorCode: input.errorCode,
        ...(input.resetAttemptCount ? { attemptCount: 0 } : {}),
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async listFindings(reviewId: string): Promise<readonly ProposedCodeReviewFinding[]> {
    const rows = await this.knex("code_review_findings")
      .where({ reviewId, validationStatus: "accepted" })
      .orderBy("createdAt", "asc")
      .orderBy("id", "asc");
    return rows.map(row => Object.freeze({
      severity: row.severity,
      origin: row.origin,
      title: row.title,
      explanation: row.explanation,
      confidence: Number(row.confidence),
      location: Object.freeze(JSON.parse(String(row.locationJson))),
      evidence: Object.freeze(JSON.parse(String(row.evidenceJson))),
      suggestion: row.suggestionJson
        ? Object.freeze(JSON.parse(String(row.suggestionJson)))
        : undefined,
    }) as ProposedCodeReviewFinding);
  }

  async listFiles(reviewId: string): Promise<readonly PersistedCodeReviewFile[]> {
    const rows = await this.knex("code_review_files").where({ reviewId }).orderBy("ordinal", "asc");
    return Object.freeze(rows.map(row => Object.freeze({
      path: String(row.path),
      previousPath: row.previousPath ? String(row.previousPath) : undefined,
      status: String(row.status),
      additions: Number(row.additions),
      deletions: Number(row.deletions),
      changes: Number(row.changes),
      baseBlobSha: row.baseBlobSha ? String(row.baseBlobSha) : undefined,
      headBlobSha: row.headBlobSha ? String(row.headBlobSha) : undefined,
      patch: row.patch ? String(row.patch) : undefined,
      eligible: Boolean(row.eligible),
      exclusionReason: row.exclusionReason ? String(row.exclusionReason) : undefined,
      contentHash: row.contentHash ? String(row.contentHash) : undefined,
      sizeBytes: row.sizeBytes === null || row.sizeBytes === undefined ? undefined : Number(row.sizeBytes),
      reviewedAt: row.reviewedAt ? new Date(row.reviewedAt) : undefined,
      summary: row.reviewSummary ? String(row.reviewSummary) : undefined,
      instructionPaths: Object.freeze(JSON.parse(String(row.instructionPathsJson ?? "[]")) as string[]),
      instructionBundleHash: row.instructionBundleHash ? String(row.instructionBundleHash) : undefined,
    })));
  }

  async getReport(reviewId: string): Promise<CodeReviewReport | undefined> {
    const row = await this.knex<CodeReviewRow>("code_reviews").where({ id: reviewId }).first();
    return row ? mapReport(row) : undefined;
  }

  async saveReportIfAbsent(
    reviewId: string,
    reviewLeaseToken: string,
    report: CodeReviewReport,
  ): Promise<CodeReviewReport> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken: reviewLeaseToken, status: "validating" })
      .whereNull("reportGeneratedAt")
      .update({
        reportOverview: report.overview,
        reportChangesJson: JSON.stringify(report.changes),
        reportVersion: report.version,
        reportGeneratedAt: report.generatedAt,
        updatedAt: this.knex.fn.now(),
      });
    if (updated !== 1) {
      const existing = await this.getReport(reviewId);
      if (existing) return existing;
      throw new Error("Code-review report lease was lost before persistence");
    }
    const persisted = await this.getReport(reviewId);
    if (!persisted) throw new Error("Code-review report could not be persisted");
    return persisted;
  }

  async complete(reviewId: string, leaseToken: string, reviewUrl?: string): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken, status: "publishing" })
      .andWhere("leaseExpiresAt", ">", databaseLeaseTime(this.knex))
      .update({
        status: "completed",
        coverageStatus: "complete",
        reviewUrl: reviewUrl ?? null,
        completedAt: this.knex.fn.now(),
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async beginFailure(reviewId: string, leaseToken: string, errorCode: string): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken })
      .whereNotIn("status", ["completed", "failed", "cancelled", "superseded"])
      .update({
        status: "failing",
        errorCode,
        completedAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        attemptCount: 0,
        nextAttemptAt: null,
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async completeFailure(reviewId: string, leaseToken: string, errorCode?: string): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken, status: "failing" })
      .update({
        status: "failed",
        ...(errorCode ? { errorCode } : {}),
        completedAt: this.knex.fn.now(),
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async fail(reviewId: string, leaseToken: string | undefined, errorCode: string): Promise<boolean> {
    const query = this.knex("code_reviews").where({ id: reviewId });
    if (leaseToken) query.andWhere({ leaseToken });
    else query.whereNotIn("status", ["completed", "failed", "cancelled", "superseded"]);
    const updated = await query.update({
      status: "failed",
      errorCode,
      completedAt: this.knex.fn.now(),
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: this.knex.fn.now(),
    });
    return updated === 1;
  }

  async claimCancellation(reviewId: string): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const updated = await trx("code_reviews")
        .where({ id: reviewId })
        .whereNotIn("status", [
          "cancelling",
          "failing",
          "completed",
          "failed",
          "cancelled",
          "superseded",
        ])
        .update({
          status: "cancelling",
          errorCode: null,
          completedAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
          attemptCount: 0,
          nextAttemptAt: null,
          updatedAt: trx.fn.now(),
        });
      if (updated !== 1) return false;
      await trx("code_review_work_units")
        .where({ reviewId })
        .whereIn("status", ["pending", "processing"])
        .update({
          status: "cancelled",
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          errorCode: "review_cancelling",
          updatedAt: trx.fn.now(),
        });
      await trx("code_review_publications")
        .where({ reviewId })
        .whereNot({ status: "completed" })
        .update({
          status: "pending",
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          errorCode: "review_cancelling",
          updatedAt: trx.fn.now(),
        });
      return true;
    });
  }

  async releaseReviewLease(reviewId: string, leaseToken: string): Promise<boolean> {
    const updated = await this.knex("code_reviews")
      .where({ id: reviewId, leaseToken })
      .whereNotIn("status", TERMINAL_CODE_REVIEW_STATUSES)
      .update({
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: null,
        attemptCount: this.knex.raw(
          "CASE WHEN ?? > 0 THEN ?? - 1 ELSE 0 END",
          ["attemptCount", "attemptCount"],
        ),
        updatedAt: this.knex.fn.now(),
      });
    return updated === 1;
  }

  async completeCancellation(
    reviewId: string,
    leaseToken?: string,
    errorCode?: string,
  ): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const query = trx<CodeReviewRow>("code_reviews").where({ id: reviewId, status: "cancelling" });
      if (leaseToken) query.andWhere({ leaseToken });
      if (isPostgres(trx)) query.forUpdate();
      const row = await query.first();
      if (!row) return false;
      const updated = await trx("code_reviews")
        .where({ id: reviewId, status: "cancelling" })
        .modify(builder => {
          if (leaseToken) builder.andWhere({ leaseToken });
        })
        .update({
          status: row.supersededByReviewId ? "superseded" : "cancelled",
          errorCode: errorCode ?? null,
          completedAt: trx.fn.now(),
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          updatedAt: trx.fn.now(),
        });
      return updated === 1;
    });
  }

  async cancel(reviewId: string): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const cancelledIds = await cancelReviewRows(trx, [reviewId]);
      return cancelledIds.length === 1;
    });
  }

  async cancelMany(reviewIds: readonly string[]): Promise<number> {
    if (reviewIds.length === 0) return 0;
    return this.knex.transaction(async trx => {
      const cancelledIds = await cancelReviewRows(trx, reviewIds);
      return cancelledIds.length;
    });
  }

  async listActive(repositoryId: string, pullRequestNumber: number): Promise<readonly CodeReview[]> {
    const rows = await this.knex<CodeReviewRow>("code_reviews")
      .where({ repositoryId, pullRequestNumber })
      .whereNotIn("status", TERMINAL_CODE_REVIEW_STATUSES)
      .orderBy("reviewGeneration", "asc");
    return rows.map(mapReview);
  }

  async get(reviewId: string): Promise<CodeReview | undefined> {
    const row = await this.knex<CodeReviewRow>("code_reviews").where({ id: reviewId }).first();
    return row ? mapReview(row) : undefined;
  }

  async getByCheckRunId(checkRunId: string): Promise<CodeReview | undefined> {
    const row = await this.knex<CodeReviewRow>("code_reviews").where({ checkRunId }).first();
    return row ? mapReview(row) : undefined;
  }

  async list(limit: number): Promise<readonly CodeReview[]> {
    const rows = await this.knex<CodeReviewRow>("code_reviews")
      .orderBy("createdAt", "desc")
      .orderBy("id", "asc")
      .limit(limit);
    return rows.map(mapReview);
  }
}

async function insertWebhookDelivery(
  trx: Knex.Transaction,
  input: CreateOrRecoverCheckRerunInput,
  targetReviewId: string,
): Promise<void> {
  await trx("code_review_webhook_deliveries").insert({
    id: randomUUID(),
    deliveryIdHash: input.deliveryIdHash,
    sourceReviewId: input.sourceReviewId,
    targetReviewId,
    eventAction: input.eventAction,
    createdAt: trx.fn.now(),
  });
}

async function revokePublicationClaims(
  trx: Knex.Transaction,
  reviewIds: readonly string[],
  errorCode = "review_superseded",
): Promise<void> {
  if (reviewIds.length === 0) return;
  await trx("code_review_publications")
    .whereIn("reviewId", reviewIds)
    .whereNot({ status: "completed" })
    .update({
      status: "pending",
      leaseToken: null,
      leaseExpiresAt: null,
      errorCode,
      updatedAt: trx.fn.now(),
    });
}

async function cancelReviewRows(
  trx: Knex.Transaction,
  reviewIds: readonly string[],
): Promise<readonly string[]> {
  let query = trx<CodeReviewRow>("code_reviews")
    .whereIn("id", reviewIds)
    .whereNotIn("status", TERMINAL_CODE_REVIEW_STATUSES)
    .select("id");
  if (isPostgres(trx)) query = query.forUpdate();
  const rows = await query;
  const cancellableIds = rows.map(row => String(row.id));
  if (cancellableIds.length === 0) return Object.freeze([]);
  await trx("code_reviews")
    .whereIn("id", cancellableIds)
    .whereNotIn("status", TERMINAL_CODE_REVIEW_STATUSES)
    .update({
      status: "cancelled",
      completedAt: trx.fn.now(),
      leaseToken: null,
      leaseExpiresAt: null,
      nextAttemptAt: null,
      updatedAt: trx.fn.now(),
    });
  await cancelPendingWorkForReviews(trx, cancellableIds, "review_cancelled");
  await revokePublicationClaims(trx, cancellableIds, "review_cancelled");
  return Object.freeze(cancellableIds);
}

async function cancelPendingWorkForReviews(
  trx: Knex.Transaction,
  reviewIds: readonly string[],
  errorCode: string,
): Promise<void> {
  if (reviewIds.length === 0) return;
  await trx("code_review_work_units")
    .whereIn("reviewId", reviewIds)
    .whereIn("status", ["pending", "processing"])
    .update({
      status: "cancelled",
      leaseToken: null,
      leaseExpiresAt: null,
      nextAttemptAt: null,
      errorCode,
      updatedAt: trx.fn.now(),
    });
}

function sourceManifestMatches(
  existingRows: readonly Record<string, unknown>[],
  files: readonly PersistedCodeReviewFile[],
): boolean {
  if (existingRows.length !== files.length) return false;
  const existingByPath = new Map(existingRows.map(row => [String(row.path), row]));
  return files.every((file, ordinal) => {
    const row = existingByPath.get(file.path);
    if (!row) return false;
    return Number(row.ordinal) === ordinal
      && nullableString(row.previousPath) === nullableString(file.previousPath)
      && String(row.status) === file.status
      && Number(row.additions) === file.additions
      && Number(row.deletions) === file.deletions
      && Number(row.changes) === file.changes
      && nullableString(row.baseBlobSha) === nullableString(file.baseBlobSha)
      && nullableString(row.headBlobSha) === nullableString(file.headBlobSha)
      && nullableString(row.patch) === nullableString(file.patch)
      && Boolean(row.eligible) === file.eligible
      && nullableString(row.exclusionReason) === nullableString(file.exclusionReason)
      && nullableString(row.contentHash) === nullableString(file.contentHash)
      && nullableNumber(row.sizeBytes) === nullableNumber(file.sizeBytes)
      && String(row.instructionPathsJson ?? "[]") === JSON.stringify(file.instructionPaths ?? [])
      && nullableString(row.instructionBundleHash) === nullableString(file.instructionBundleHash);
  });
}

function nullableString(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

function nullableNumber(value: unknown): number | null {
  return value === undefined || value === null ? null : Number(value);
}

function mapSettings(row: Record<string, unknown>): CodeReviewRepositorySettings {
  return Object.freeze({
    repositoryId: String(row.repositoryId),
    owner: String(row.owner),
    name: String(row.name),
    installationId: String(row.providerInstallationId),
    appProfile: String(row.appProfile),
    enabled: Boolean(row.enabled),
    executionServiceUserId: String(row.executionServiceUserId),
    policy: parsePersistedPolicy(row.policyJson),
  });
}

function parsePersistedPolicy(value: unknown): CodeReviewPolicy {
  const parsed = JSON.parse(String(value)) as Partial<CodeReviewPolicy> & {
    limits?: Partial<CodeReviewPolicy["limits"]> & { maximumAgentSteps?: number };
  };
  if (!parsed || typeof parsed !== "object" || !parsed.limits || !Array.isArray(parsed.generatedPathPatterns)) {
    throw new Error("Stored code-review policy is invalid");
  }
  const maximumAgentAttempts = Math.min(
    parsed.limits.maximumAgentAttempts ?? parsed.limits.maximumAgentSteps ?? 2,
    2,
  );
  const persistedLimits = { ...parsed.limits };
  delete persistedLimits.maximumAgentSteps;
  const policy = Object.freeze({
    ...parsed,
    limits: Object.freeze({
      ...persistedLimits,
      maximumAgentAttempts,
      maximumAgentOutputTokens: parsed.limits.maximumAgentOutputTokens ?? 8_192,
      maximumFilesPerWorkUnit: parsed.limits.maximumFilesPerWorkUnit ?? 20,
      maximumRepositoryInstructionBytes: parsed.limits.maximumRepositoryInstructionBytes ?? 65_536,
      maximumRepositoryInstructionTotalBytes: parsed.limits.maximumRepositoryInstructionTotalBytes ?? 262_144,
      maximumRepositoryInstructionDepth: parsed.limits.maximumRepositoryInstructionDepth ?? 32,
      maximumRepositoryInstructionCandidates: parsed.limits.maximumRepositoryInstructionCandidates ?? 512,
      maximumReportInputTokens: parsed.limits.maximumReportInputTokens ?? 24_000,
      maximumReviewBodyCharacters: parsed.limits.maximumReviewBodyCharacters ?? 60_000,
      maximumSuggestionLines: parsed.limits.maximumSuggestionLines ?? 20,
      maximumSuggestionBytes: parsed.limits.maximumSuggestionBytes ?? 8_192,
    }),
    generatedPathPatterns: Object.freeze([...parsed.generatedPathPatterns]),
  }) as CodeReviewPolicy;
  assertValidCodeReviewPolicy(policy);
  return policy;
}

function resolveMatchingTriggerDelivery(
  candidates: readonly TriggerDeliveryRow[],
  input: CreateOrRecoverTriggeredCodeReviewInput,
): TriggerDeliveryRow | undefined {
  const byJti = candidates.find(delivery => String(delivery.jtiHash) === input.trigger.jtiHash);
  const byWorkflowAttempt = candidates.find(delivery => (
    String(delivery.repositoryId) === input.trigger.repositoryId
    && String(delivery.workflowRunId) === input.trigger.runId
    && Number(delivery.workflowRunAttempt) === input.trigger.runAttempt
  ));
  if (byJti && String(byJti.repositoryId) !== input.trigger.repositoryId) {
    throw new Error("Code-review trigger identity belongs to another repository");
  }
  if (byJti && (
    String(byJti.workflowRunId) !== input.trigger.runId
    || Number(byJti.workflowRunAttempt) !== input.trigger.runAttempt
  )) {
    throw new Error("Code-review trigger JTI conflicts with its workflow run identity");
  }
  if (byJti && byWorkflowAttempt && String(byJti.reviewId) !== String(byWorkflowAttempt.reviewId)) {
    throw new Error("Code-review trigger identities resolve to different stored reviews");
  }
  return byJti ?? byWorkflowAttempt;
}

function assertMatchingTriggeredReview(
  review: CodeReviewRow,
  input: CreateOrRecoverTriggeredCodeReviewInput,
): void {
  const matches = review.repositoryId === input.repository.repositoryId
    && Number(review.pullRequestNumber) === input.pullRequestNumber
    && review.baseRevision === input.baseRevision
    && review.headRevision === input.headRevision
    && review.mergeBaseRevision === input.mergeBaseRevision
    && review.effectivePolicyHash === input.policyHash;
  if (!matches) {
    throw new Error("Code-review trigger delivery conflicts with its stored review target");
  }
}

function mapReview(row: CodeReviewRow): CodeReview {
  return Object.freeze({
    id: row.id,
    provider: row.provider,
    repositoryId: row.repositoryId,
    pullRequestNumber: Number(row.pullRequestNumber),
    revision: Object.freeze({
      baseRevision: row.baseRevision,
      headRevision: row.headRevision,
      mergeBaseRevision: row.mergeBaseRevision,
    }),
    effectivePolicyHash: row.effectivePolicyHash,
    reviewGeneration: Number(row.reviewGeneration),
    status: row.status,
    coverageStatus: row.coverageStatus,
    mode: row.mode,
    model: row.model,
    checkRunId: row.checkRunId ?? null,
    reviewUrl: row.reviewUrl ?? null,
    errorCode: row.errorCode ?? null,
    supersededByReviewId: row.supersededByReviewId ?? null,
    createdAt: new Date(row.createdAt),
    startedAt: row.startedAt ? new Date(row.startedAt) : null,
    completedAt: row.completedAt ? new Date(row.completedAt) : null,
    updatedAt: new Date(row.updatedAt),
  });
}

function mapReport(row: CodeReviewRow): CodeReviewReport | undefined {
  if (!row.reportOverview || !row.reportChangesJson || !row.reportVersion || !row.reportGeneratedAt) {
    return undefined;
  }
  return Object.freeze({
    overview: row.reportOverview,
    changes: Object.freeze(JSON.parse(row.reportChangesJson) as string[]),
    version: Number(row.reportVersion),
    generatedAt: new Date(row.reportGeneratedAt),
  });
}

function isPostgres(knex: Knex | Knex.Transaction): boolean {
  return String(knex.client.config.client).includes("pg");
}

function databaseLeaseTime(knex: Knex): Knex.Raw {
  // Knex stores SQLite lease dates as Unix epoch milliseconds.
  if (knex.client.dialect === "sqlite3") return knex.raw("round(unixepoch('subsec') * 1000)");
  return knex.fn.now();
}

async function requireReviewLease(
  trx: Knex.Transaction,
  reviewId: string,
  reviewLeaseToken: string,
  expectedStatus: CodeReviewStatus,
): Promise<void> {
  let query = trx("code_reviews")
    .where({
      id: reviewId,
      leaseToken: reviewLeaseToken,
      status: expectedStatus,
    })
    .where("leaseExpiresAt", ">", new Date())
    .select("id");
  if (isPostgres(trx)) query = query.forUpdate();
  if (!await query.first()) {
    throw new CodeReviewLeaseLostError("Code-review source lease was lost");
  }
}

async function requireActiveReviewLease(
  trx: Knex.Transaction,
  reviewId: string,
  reviewLeaseToken: string,
): Promise<void> {
  let query = trx("code_reviews")
    .where({ id: reviewId, leaseToken: reviewLeaseToken })
    .where("leaseExpiresAt", ">", new Date())
    .select("id");
  if (isPostgres(trx)) query = query.forUpdate();
  if (!await query.first()) {
    throw new CodeReviewLeaseLostError("Code-review parent lease was lost");
  }
}

async function supersedeActiveReviews(
  trx: Knex.Transaction,
  repositoryId: string,
  pullRequestNumber: number,
  targetReviewId: string,
): Promise<void> {
  const rows = await trx<CodeReviewRow>("code_reviews")
    .where({ repositoryId, pullRequestNumber })
    .whereNot({ id: targetReviewId })
    .whereIn("status", [
      "queued",
      "loading_source",
      "reviewing",
      "validating",
      "publishing",
      "cancelling",
      "failing",
    ])
    .select("id", "checkRunId");
  const cancellingIds = rows
    .filter(row => Boolean(row.checkRunId))
    .map(row => String(row.id));
  const terminalIds = rows
    .filter(row => !row.checkRunId)
    .map(row => String(row.id));

  if (cancellingIds.length > 0) {
    await trx("code_reviews")
      .whereIn("id", cancellingIds)
      .update({
        status: "cancelling",
        supersededByReviewId: targetReviewId,
        completedAt: null,
        errorCode: null,
        attemptCount: 0,
        nextAttemptAt: null,
        updatedAt: trx.fn.now(),
        leaseToken: null,
        leaseExpiresAt: null,
      });
  }
  if (terminalIds.length > 0) {
    await trx("code_reviews")
      .whereIn("id", terminalIds)
      .update({
        status: "superseded",
        supersededByReviewId: targetReviewId,
        completedAt: trx.fn.now(),
        updatedAt: trx.fn.now(),
        leaseToken: null,
        leaseExpiresAt: null,
      });
  }

  const supersededIds = [...cancellingIds, ...terminalIds];
  await cancelPendingWorkForReviews(trx, supersededIds, "review_superseded");
  await revokePublicationClaims(trx, supersededIds);
}

async function lockReviewCreationScope(
  trx: Knex.Transaction,
  repositoryId: string,
): Promise<void> {
  let query = trx("code_review_repository_settings")
    .where({ repositoryId })
    .select("repositoryId");
  if (isPostgres(trx)) query = query.forUpdate();
  const row = await query.first();
  if (!row) throw new Error("Code-review repository settings are unavailable");
}

export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { readonly code?: unknown; readonly errno?: unknown; readonly message?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  if (code === "23505"
    || code === "SQLITE_CONSTRAINT_UNIQUE"
    || code === "SQLITE_CONSTRAINT_PRIMARYKEY"
    || candidate.errno === 2_067
    || candidate.errno === 1_555) {
    return true;
  }
  if (code !== "SQLITE_CONSTRAINT" && code !== "19" && candidate.errno !== 19) return false;
  const message = typeof candidate.message === "string" ? candidate.message : "";
  return /\b(?:UNIQUE constraint failed|PRIMARY KEY)\b/i.test(message);
}
