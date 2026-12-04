import { expect } from "chai";
import knexFactory, { type Knex } from "knex";
import sinon from "sinon";
import type { CodeReviewPolicy } from "../../domain/models/CodeReviewPolicy.js";
import { computeCodeReviewPolicyHash } from "../../domain/models/CodeReviewPolicy.js";
import type { CodeReviewRepositorySettings } from "../../domain/ports/CodeReviewRepository.js";
import { up as createCodeReviewTables } from "./db/knex/migrations/code_reviews/20260720000200_create_code_review_tables.js";
import { KnexCodeReviewRepository } from "./repositories/KnexCodeReviewRepository.js";

const policy: CodeReviewPolicy = Object.freeze({
  version: 1,
  mode: "advisory",
  model: "openai/gpt-5.6-terra",
  evidenceMode: "refetch",
  verifier: "required-for-blocking",
  limits: Object.freeze({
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
  }),
  generatedPathPatterns: Object.freeze(["**/dist/**"]),
});

describe("KnexCodeReviewRepository", () => {
  let knex: Knex;
  let repository: KnexCodeReviewRepository;
  let settings: CodeReviewRepositorySettings;

  beforeEach(async () => {
    sinon.useFakeTimers({ now: new Date("2026-07-20T00:00:00.000Z") });
    knex = knexFactory({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await knex.raw("PRAGMA foreign_keys = ON");
    await createCodeReviewTables(knex);
    repository = new KnexCodeReviewRepository(knex);
    settings = Object.freeze({
      repositoryId: "789",
      owner: "gaia-framework",
      name: "acceptance",
      installationId: "123",
      appProfile: "codeReview",
      enabled: true,
      executionServiceUserId: "service-1",
      policy,
    });
    await repository.saveRepositorySettings(settings, "service-1");
  });

  afterEach(async () => {
    await knex.destroy();
    sinon.restore();
  });

  it("normalizes legacy persisted agent limits", async () => {
    const legacyPolicy = JSON.parse(JSON.stringify(policy)) as {
      limits: Record<string, unknown>;
    };
    legacyPolicy.limits.maximumAgentSteps = 20;
    delete legacyPolicy.limits.maximumAgentAttempts;
    delete legacyPolicy.limits.maximumAgentOutputTokens;
    await knex("code_review_repository_settings").where({ repositoryId: settings.repositoryId }).update({
      policyJson: JSON.stringify(legacyPolicy),
    });

    const normalized = (await repository.getRepositorySettings(settings.repositoryId))?.policy.limits;
    expect(normalized?.maximumAgentAttempts).to.equal(2);
    expect(normalized?.maximumAgentOutputTokens).to.equal(8_192);
    expect(normalized).not.to.have.property("maximumAgentSteps");
  });

  it("recovers duplicate canonical deliveries and allocates explicit rerun generations", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 7,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const first = await repository.createOrRecover(input);
    const duplicate = await repository.createOrRecover(input);
    const rerun = await repository.createOrRecover({ ...input, rerun: true });

    expect(duplicate.id).to.equal(first.id);
    expect(rerun.id).not.to.equal(first.id);
    expect(rerun.reviewGeneration).to.equal(2);
    expect((await repository.get(first.id))?.status).to.equal("superseded");
  });

  it("leaves only one active review when different revisions are requested concurrently", async () => {
    const base = {
      repository: settings,
      pullRequestNumber: 70,
      baseRevision: "a".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };

    await Promise.all([
      repository.createOrRecover({ ...base, headRevision: "b".repeat(40) }),
      repository.createOrRecover({ ...base, headRevision: "d".repeat(40) }),
    ]);

    const rows = await knex("code_reviews")
      .where({ repositoryId: settings.repositoryId, pullRequestNumber: 70 })
      .select("status");
    expect(rows).to.have.length(2);
    expect(rows.filter(row => row.status === "queued")).to.have.length(1);
    expect(rows.filter(row => row.status === "superseded")).to.have.length(1);
  });

  it("resets exhausted attempts when a failed canonical review is requested again", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 71,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const review = await repository.createOrRecover(input);
    await knex("code_reviews").where({ id: review.id }).update({
      status: "failed",
      attemptCount: 8,
      errorCode: "attempts_exhausted",
      completedAt: knex.fn.now(),
    });
    await knex("code_review_work_units").insert({
      id: "failed-unit",
      reviewId: review.id,
      ordinal: 0,
      filePathsJson: "[]",
      status: "failed",
      attemptCount: 8,
      errorCode: "attempts_exhausted",
      leaseToken: "expired-lease",
      leaseExpiresAt: new Date("2026-07-20T00:00:00Z"),
    });
    const newer = await repository.createOrRecover({
      ...input,
      headRevision: "d".repeat(40),
    });

    const recovered = await repository.createOrRecover(input);
    const row = await knex("code_reviews").where({ id: review.id }).first();

    expect(recovered.id).to.equal(review.id);
    expect(recovered.status).to.equal("queued");
    expect(row?.attemptCount).to.equal(0);
    expect(row?.errorCode).to.be.null;
    const unit = await knex("code_review_work_units").where({ id: "failed-unit" }).first();
    expect(unit).to.include({ status: "pending", attemptCount: 0, errorCode: null, leaseToken: null });
    expect(await repository.get(newer.id)).to.deep.include({
      status: "superseded",
      supersededByReviewId: recovered.id,
    });
  });

  it("does not overwrite a terminal review through tokenless failure cleanup", async () => {
    const review = await repository.createOrRecover({
      repository: settings,
      pullRequestNumber: 72,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    });
    await knex("code_reviews").where({ id: review.id }).update({
      status: "completed",
      coverageStatus: "complete",
      completedAt: knex.fn.now(),
    });

    expect(await repository.fail(review.id, undefined, "late_cleanup")).to.equal(false);
    expect(await repository.get(review.id)).to.include({ status: "completed", errorCode: null });
  });

  it("treats repeated OIDC identities and workflow attempts as duplicate deliveries", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 8,
      baseRevision: "d".repeat(40),
      headRevision: "e".repeat(40),
      mergeBaseRevision: "f".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: true,
      trigger: {
        jtiHash: "1".repeat(64),
        repositoryId: settings.repositoryId,
        runId: "100",
        runAttempt: 1,
        expiresAt: new Date("2026-07-20T01:00:00Z"),
      },
    };
    const first = await repository.createOrRecoverFromTrigger(input);
    const duplicateIdentity = await repository.createOrRecoverFromTrigger(input);
    const duplicateAttempt = await repository.createOrRecoverFromTrigger({
      ...input,
      trigger: { ...input.trigger, jtiHash: "2".repeat(64) },
    });

    expect(duplicateIdentity.id).to.equal(first.id);
    expect(duplicateAttempt.id).to.equal(first.id);
    expect(first.reviewGeneration).to.equal(1);
    const reviewCount = await knex("code_reviews")
      .where({ pullRequestNumber: 8 })
      .count<{ count: number }>("* as count")
      .first();
    expect(Number(reviewCount?.count)).to.equal(1);
  });

  it("rejects a reused trigger JTI with conflicting workflow metadata", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 8,
      baseRevision: "d".repeat(40),
      headRevision: "e".repeat(40),
      mergeBaseRevision: "f".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: true,
      trigger: {
        jtiHash: "7".repeat(64),
        repositoryId: settings.repositoryId,
        runId: "100",
        runAttempt: 1,
        expiresAt: new Date("2026-07-20T01:00:00Z"),
      },
    };
    await repository.createOrRecoverFromTrigger(input);

    let failure: unknown;
    try {
      await repository.createOrRecoverFromTrigger({
        ...input,
        trigger: { ...input.trigger, runId: "101" },
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Code-review trigger JTI conflicts with its workflow run identity",
    );
  });

  it("rejects altered review input for a repeated workflow attempt", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 8,
      baseRevision: "d".repeat(40),
      headRevision: "e".repeat(40),
      mergeBaseRevision: "f".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: true,
      trigger: {
        jtiHash: "8".repeat(64),
        repositoryId: settings.repositoryId,
        runId: "102",
        runAttempt: 1,
        expiresAt: new Date("2026-07-20T01:00:00Z"),
      },
    };
    await repository.createOrRecoverFromTrigger(input);

    let failure: unknown;
    try {
      await repository.createOrRecoverFromTrigger({
        ...input,
        pullRequestNumber: 9,
        trigger: { ...input.trigger, jtiHash: "9".repeat(64) },
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Code-review trigger delivery conflicts with its stored review target",
    );
  });

  it("rejects trigger metadata that cross-matches two stored deliveries", async () => {
    const firstInput = {
      repository: settings,
      pullRequestNumber: 8,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: true,
      trigger: {
        jtiHash: "a".repeat(64),
        repositoryId: settings.repositoryId,
        runId: "201",
        runAttempt: 1,
        expiresAt: new Date("2026-07-20T01:00:00Z"),
      },
    };
    const secondInput = {
      ...firstInput,
      pullRequestNumber: 9,
      headRevision: "d".repeat(40),
      trigger: {
        ...firstInput.trigger,
        jtiHash: "b".repeat(64),
        runId: "202",
      },
    };
    await repository.createOrRecoverFromTrigger(firstInput);
    await repository.createOrRecoverFromTrigger(secondInput);

    let failure: unknown;
    try {
      await repository.createOrRecoverFromTrigger({
        ...secondInput,
        trigger: { ...secondInput.trigger, jtiHash: firstInput.trigger.jtiHash },
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Code-review trigger JTI conflicts with its workflow run identity",
    );
  });

  it("rejects a trigger identity bound to a different repository", async () => {
    const input = {
      repository: settings,
      pullRequestNumber: 82,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
      trigger: {
        jtiHash: "3".repeat(64),
        repositoryId: "different-repository",
        runId: "101",
        runAttempt: 1,
        expiresAt: new Date("2026-07-20T01:00:00Z"),
      },
    };

    let failure: unknown;
    try {
      await repository.createOrRecoverFromTrigger(input);
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.equal(
      "Code-review trigger repository does not match the configured repository",
    );
  });

  it("creates one rerun generation for repeated Check deliveries and source-button clicks", async () => {
    const canonical = {
      repository: settings,
      pullRequestNumber: 81,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const source = await repository.createOrRecover(canonical);
    await repository.setCheckRun(source.id, "check-81");
    await knex("code_reviews").where({ id: source.id }).update({
      status: "completed",
      coverageStatus: "complete",
      completedAt: knex.fn.now(),
    });
    const rerunInput = {
      ...canonical,
      sourceReviewId: source.id,
      deliveryIdHash: "d".repeat(64),
      eventAction: "requested_action" as const,
      rerun: true,
    };
    const first = await repository.createOrRecoverCheckRerun(rerunInput);
    const duplicateDelivery = await repository.createOrRecoverCheckRerun(rerunInput);
    const duplicateClick = await repository.createOrRecoverCheckRerun({
      ...rerunInput,
      deliveryIdHash: "e".repeat(64),
    });

    expect(first.reviewGeneration).to.equal(2);
    expect(duplicateDelivery.id).to.equal(first.id);
    expect(duplicateClick.id).to.equal(first.id);
    expect((await repository.get(source.id))?.status).to.equal("completed");
    expect(await repository.getByCheckRunId("check-81")).to.deep.include({ id: source.id });
    expect(Number((await knex("code_review_webhook_deliveries").count({ count: "*" }).first())?.count))
      .to.equal(1);
  });

  it("rejects conflicting Check-rerun delivery and source identities", async () => {
    const canonical = {
      repository: settings,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const firstSource = await repository.createOrRecover({ ...canonical, pullRequestNumber: 91 });
    const secondSource = await repository.createOrRecover({ ...canonical, pullRequestNumber: 92 });
    const firstDeliveryHash = "1".repeat(64);
    await repository.createOrRecoverCheckRerun({
      ...canonical,
      pullRequestNumber: 91,
      sourceReviewId: firstSource.id,
      deliveryIdHash: firstDeliveryHash,
      eventAction: "requested_action",
      rerun: true,
    });
    await repository.createOrRecoverCheckRerun({
      ...canonical,
      pullRequestNumber: 92,
      sourceReviewId: secondSource.id,
      deliveryIdHash: "2".repeat(64),
      eventAction: "requested_action",
      rerun: true,
    });

    await expectRejected(
      repository.createOrRecoverCheckRerun({
        ...canonical,
        pullRequestNumber: 92,
        sourceReviewId: secondSource.id,
        deliveryIdHash: firstDeliveryHash,
        eventAction: "requested_action",
        rerun: true,
      }),
      "delivery identities conflict",
    );
  });

  it("rejects a Check rerun whose source review belongs to another pull request or repository", async () => {
    const canonical = {
      repository: settings,
      pullRequestNumber: 82,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const source = await repository.createOrRecover(canonical);
    const baseInput = {
      ...canonical,
      sourceReviewId: source.id,
      deliveryIdHash: "4".repeat(64),
      eventAction: "requested_action" as const,
      rerun: true,
    };

    await expectRejected(
      repository.createOrRecoverCheckRerun({ ...baseInput, pullRequestNumber: 83 }),
      "does not match the target repository and pull request",
    );
    const foreignSettings = Object.freeze({
      ...settings,
      repositoryId: "foreign-repository",
      owner: "foreign-owner",
      name: "foreign-repository",
    });
    await repository.saveRepositorySettings(foreignSettings, "service-1");
    const foreignSource = await repository.createOrRecover({
      ...canonical,
      repository: foreignSettings,
    });
    await expectRejected(
      repository.createOrRecoverCheckRerun({
        ...baseInput,
        sourceReviewId: foreignSource.id,
        deliveryIdHash: "5".repeat(64),
      }),
      "does not match the target repository and pull request",
    );
  });

  it("creates an explicit current-revision generation instead of recovering unrelated work", async () => {
    const sourceCanonical = {
      repository: settings,
      pullRequestNumber: 83,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    };
    const source = await repository.createOrRecover(sourceCanonical);
    await repository.setCheckRun(source.id, "check-83-source");
    await knex("code_reviews").where({ id: source.id }).update({
      status: "completed",
      coverageStatus: "complete",
      completedAt: knex.fn.now(),
    });
    const currentCanonical = {
      ...sourceCanonical,
      baseRevision: "1".repeat(40),
      headRevision: "2".repeat(40),
      mergeBaseRevision: "3".repeat(40),
    };
    const existingCurrent = await repository.createOrRecover(currentCanonical);
    await repository.setCheckRun(existingCurrent.id, "check-83-current");

    const target = await repository.createOrRecoverCheckRerun({
      ...currentCanonical,
      sourceReviewId: source.id,
      deliveryIdHash: "f".repeat(64),
      eventAction: "rerequested",
      rerun: true,
    });

    expect(target.id).not.to.equal(existingCurrent.id);
    expect(target.reviewGeneration).to.equal(2);
    expect(target.revision).to.deep.equal({
      baseRevision: currentCanonical.baseRevision,
      headRevision: currentCanonical.headRevision,
      mergeBaseRevision: currentCanonical.mergeBaseRevision,
    });
    expect(await repository.get(existingCurrent.id)).to.deep.include({
      status: "cancelling",
      supersededByReviewId: target.id,
    });
    expect(await repository.completeCancellation(existingCurrent.id)).to.equal(true);
    expect(await repository.get(existingCurrent.id)).to.deep.include({
      status: "superseded",
      supersededByReviewId: target.id,
    });
  });

  it("recovers an expired review lease with a new token", async () => {
    const review = await repository.createOrRecover({
      repository: settings,
      pullRequestNumber: 9,
      baseRevision: "1".repeat(40),
      headRevision: "2".repeat(40),
      mergeBaseRevision: "3".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    });
    expect(await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 1_000, 5)).to.equal(void 0);
    await repository.setCheckRun(review.id, "check-9");
    const first = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 1_000, 5);
    expect(first).to.not.equal(void 0);
    expect(await repository.leaseNext(new Date("2026-07-20T00:00:00.500Z"), 1_000, 5)).to.equal(void 0);
    const recovered = await repository.leaseNext(new Date("2026-07-20T00:00:01.001Z"), 1_000, 5);
    expect(recovered?.review.id).to.equal(first?.review.id);
    expect(recovered?.leaseToken).not.to.equal(first?.leaseToken);
  });

  it("defers transient publication work without discarding the durable review", async () => {
    const review = await createReview(14);
    const firstLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!firstLease) throw new Error("Expected review lease");
    expect(firstLease.attemptCount).to.equal(1);
    const nextAttemptAt = new Date("2026-07-20T00:00:05Z");
    expect(await repository.deferReview({
      reviewId: review.id,
      reviewLeaseToken: firstLease.leaseToken,
      errorCode: "publication_retry_scheduled",
      nextAttemptAt,
    })).to.equal(true);
    expect(await repository.leaseNext(new Date("2026-07-20T00:00:04.999Z"), 60_000, 5))
      .to.equal(void 0);
    const resumed = await repository.leaseNext(nextAttemptAt, 60_000, 5);
    expect(resumed?.review.id).to.equal(review.id);
    expect(resumed?.attemptCount).to.equal(2);
    const row = await knex("code_reviews").where({ id: review.id }).first();
    expect(row?.errorCode).to.satisfy((value: unknown) => value === null);
    expect(row?.nextAttemptAt).to.satisfy((value: unknown) => value === null);
  });

  it("releases a shutdown lease without consuming a review attempt", async () => {
    const review = await createReview(21);
    const firstLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      60_000,
      5,
    );
    expect(firstLease?.review.id).to.equal(review.id);
    if (!firstLease) throw new Error("Expected review lease");

    expect(await repository.releaseReviewLease(review.id, firstLease.leaseToken)).to.equal(true);
    const resumed = await repository.leaseNext(
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    expect(resumed?.review.id).to.equal(review.id);
    expect(resumed?.attemptCount).to.equal(1);
  });

  it("resets an exhausted cancellation retry window without making the review terminal", async () => {
    const review = await repository.createOrRecover({
      repository: settings,
      pullRequestNumber: 72,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    });
    await repository.setCheckRun(review.id, "99");
    expect(await repository.claimCancellation(review.id)).to.equal(true);
    await knex("code_reviews").where({ id: review.id }).update({ attemptCount: 8 });
    const lease = await repository.leaseNext(new Date(), 60_000, 9);
    if (!lease) throw new Error("Expected cancellation lease");

    expect(await repository.deferReview({
      reviewId: review.id,
      reviewLeaseToken: lease.leaseToken,
      errorCode: "cancellation_cleanup_required",
      nextAttemptAt: new Date(Date.now() + 60_000),
      resetAttemptCount: true,
    })).to.equal(true);

    const persisted = await knex("code_reviews").where({ id: review.id }).first();
    expect(persisted).to.include({
      status: "cancelling",
      attemptCount: 0,
      errorCode: "cancellation_cleanup_required",
    });
    expect(persisted?.completedAt).to.be.null;
  });

  it("rejects source mutations from a stale parent review lease", async () => {
    const review = await createReview(22);
    const staleLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      60_000,
      5,
    );
    if (!staleLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      staleLease.leaseToken,
      "loading_source",
      activeLeaseTime(staleLease),
    )).to.equal(true);
    expect(await repository.releaseReviewLease(review.id, staleLease.leaseToken)).to.equal(true);
    const currentLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    if (!currentLease) throw new Error("Expected replacement review lease");

    let manifestFailure: unknown;
    try {
      await repository.replaceSourceManifest(review.id, staleLease.leaseToken, [{
        path: "src/stale.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        eligible: true,
      }]);
    } catch (error) {
      manifestFailure = error;
    }
    let unitFailure: unknown;
    try {
      await repository.createWorkUnits(review.id, staleLease.leaseToken, [{
        id: "stale-unit",
        ordinal: 0,
        filePaths: Object.freeze(["src/stale.ts"]),
        status: "pending",
      }]);
    } catch (error) {
      unitFailure = error;
    }

    expect((manifestFailure as Error).message).to.equal("Code-review source lease was lost");
    expect((unitFailure as Error).message).to.equal("Code-review source lease was lost");
    expect(await repository.listFiles(review.id)).to.deep.equal([]);
    expect(await repository.listWorkUnits(review.id)).to.deep.equal([]);
    expect(await repository.releaseReviewLease(review.id, currentLease.leaseToken)).to.equal(true);
  });

  it("serializes publication ownership and recovers an abandoned publication", async () => {
    const review = await createReview(10);
    const startedAt = new Date("2026-07-20T00:00:00Z");
    const first = await repository.claimPublication(review.id, "check", review.id, startedAt, 1_000);
    expect(first.status).to.equal("claimed");
    expect((await repository.claimPublication(
      review.id,
      "check",
      review.id,
      new Date("2026-07-20T00:00:00.500Z"),
      1_000,
    )).status).to.equal("busy");
    if (first.status !== "claimed") throw new Error("Expected publication claim");
    expect(await repository.abandonPublication(
      review.id,
      "check",
      review.id,
      first.leaseToken,
      "transport_failed",
    )).to.equal(true);
    expect(await repository.abandonPublication(
      review.id,
      "check",
      review.id,
      first.leaseToken,
      "stale_transport_failed",
    )).to.equal(false);
    const recovered = await repository.claimPublication(
      review.id,
      "check",
      review.id,
      new Date("2026-07-20T00:00:00.600Z"),
      1_000,
    );
    expect(recovered.status).to.equal("claimed");
    if (recovered.status !== "claimed") throw new Error("Expected recovered publication claim");
    expect(await repository.completePublication(
      review.id,
      "check",
      review.id,
      first.leaseToken,
      "100",
    )).to.equal(false);
    expect(await repository.completePublication(
      review.id,
      "check",
      review.id,
      recovered.leaseToken,
      "101",
      "https://example.test/check/101",
    )).to.equal(true);
    const completed = await repository.claimPublication(
      review.id,
      "check",
      review.id,
      new Date("2026-07-20T00:00:02Z"),
      1_000,
    );
    expect(completed).to.deep.include({ status: "completed", remoteId: "101" });
  });

  it("leases work units atomically and does not repeat completed units", async () => {
    const review = await createReview(11);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    expect(reviewLease?.review.id).to.equal(review.id);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-1",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-1",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    expect(unitLease?.workUnit.status).to.equal("processing");
    if (!unitLease) throw new Error("Expected work-unit lease");
    expect(await repository.saveWorkUnitResult(
      review.id,
      reviewLease.leaseToken,
      "unit-1",
      unitLease.leaseToken,
      [],
      [],
      { overview: "Updated the entry point.", changes: ["Updated the entry point."] },
    )).to.equal(0);
    expect((await repository.listWorkUnits(review.id))[0]?.status).to.equal("completed");
    expect(await repository.leaseWorkUnit(
      review.id,
      "unit-1",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:02Z"),
      60_000,
      5,
    )).to.equal(void 0);
  });

  it("does not lease a work unit after its parent review lease expires", async () => {
    const review = await createReview(18);
    const reviewLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      1_000,
      5,
    );
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "expired-parent-unit",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);

    expect(await repository.leaseWorkUnit(
      review.id,
      "expired-parent-unit",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01.001Z"),
      60_000,
      5,
    )).to.equal(void 0);
  });

  it("rejects work-unit results after either durable authority lease expires", async () => {
    const review = await createReview(181);
    const reviewLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      60_000,
      5,
    );
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "expiring-result-unit",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "expiring-result-unit",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:00Z"),
      1_000,
      5,
    );
    if (!unitLease) throw new Error("Expected work-unit lease");
    await sinon.clock.tickAsync(1_001);

    let expiredUnitFailure: unknown;
    try {
      await repository.saveWorkUnitResult(
        review.id,
        reviewLease.leaseToken,
        "expiring-result-unit",
        unitLease.leaseToken,
        [],
        [],
        { overview: "Expired result.", changes: ["Expired result."] },
      );
    } catch (error) {
      expiredUnitFailure = error;
    }
    expect(expiredUnitFailure).to.be.instanceOf(Error);
    expect((expiredUnitFailure as Error).message).to.equal("Code-review work-unit lease was lost");

    const currentUnitLease = await repository.leaseWorkUnit(
      review.id,
      "expiring-result-unit",
      reviewLease.leaseToken,
      new Date(),
      60_000,
      5,
    );
    if (!currentUnitLease) throw new Error("Expected reassigned work-unit lease");
    expect(await repository.releaseReviewLease(review.id, reviewLease.leaseToken)).to.equal(true);

    let expiredReviewFailure: unknown;
    try {
      await repository.saveWorkUnitResult(
        review.id,
        reviewLease.leaseToken,
        "expiring-result-unit",
        currentUnitLease.leaseToken,
        [],
        [],
        { overview: "Unauthorized result.", changes: ["Unauthorized result."] },
      );
    } catch (error) {
      expiredReviewFailure = error;
    }
    expect(expiredReviewFailure).to.be.instanceOf(Error);
    expect((expiredReviewFailure as Error).message).to.equal("Code-review parent lease was lost");
  });

  it("defers only the transiently failing unit and resumes completed review progress", async () => {
    const review = await createReview(13);
    const firstReviewLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      60_000,
      5,
    );
    if (!firstReviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      firstReviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(firstReviewLease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, firstReviewLease.leaseToken, [{
      id: "unit-complete",
      ordinal: 0,
      filePaths: Object.freeze(["src/complete.ts"]),
      status: "pending",
    }, {
      id: "unit-retry",
      ordinal: 1,
      filePaths: Object.freeze(["src/retry.ts"]),
      status: "pending",
    }]);
    const completedLease = await repository.leaseWorkUnit(
      review.id,
      "unit-complete",
      firstReviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    if (!completedLease) throw new Error("Expected completed-unit lease");
    await repository.saveWorkUnitResult(
      review.id,
      firstReviewLease.leaseToken,
      "unit-complete",
      completedLease.leaseToken,
      [],
      [],
      { overview: "Completed stable work.", changes: ["Completed stable work."] },
    );
    const retryLease = await repository.leaseWorkUnit(
      review.id,
      "unit-retry",
      firstReviewLease.leaseToken,
      new Date("2026-07-20T00:00:02Z"),
      60_000,
      5,
    );
    if (!retryLease) throw new Error("Expected retry-unit lease");
    expect(retryLease.attemptCount).to.equal(1);
    const nextAttemptAt = new Date("2026-07-20T00:00:05Z");
    expect(await repository.deferWorkUnit({
      reviewId: review.id,
      workUnitId: "unit-retry",
      reviewLeaseToken: firstReviewLease.leaseToken,
      workUnitLeaseToken: retryLease.leaseToken,
      errorCode: "processing_retry_scheduled",
      nextAttemptAt,
    })).to.equal(true);

    const unitsAfterDeferral = await repository.listWorkUnits(review.id);
    expect(unitsAfterDeferral.map(unit => unit.status)).to.deep.equal(["completed", "pending"]);
    expect(await repository.leaseNext(new Date("2026-07-20T00:00:04.999Z"), 60_000, 5))
      .to.equal(void 0);
    const resumedReviewLease = await repository.leaseNext(nextAttemptAt, 60_000, 5);
    if (!resumedReviewLease) throw new Error("Expected resumed review lease");
    const resumedReviewRow = await knex("code_reviews").where({ id: review.id }).first();
    expect(Number(resumedReviewRow?.attemptCount)).to.equal(1);
    expect(resumedReviewRow?.nextAttemptAt).to.satisfy((value: unknown) => value === null);
    expect(resumedReviewRow?.errorCode).to.satisfy((value: unknown) => value === null);
    const resumedUnitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-retry",
      resumedReviewLease.leaseToken,
      nextAttemptAt,
      60_000,
      5,
    );
    expect(resumedUnitLease?.attemptCount).to.equal(2);
    expect(await repository.leaseWorkUnit(
      review.id,
      "unit-complete",
      resumedReviewLease.leaseToken,
      nextAttemptAt,
      60_000,
      5,
    )).to.equal(void 0);
  });

  it("persists file summaries, findings, and report recovery state atomically", async () => {
    const review = await createReview(12);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [{
      path: "src/index.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      changes: 2,
      eligible: true,
      contentHash: "a".repeat(64),
      instructionPaths: Object.freeze(["AGENTS.md"]),
      instructionBundleHash: "b".repeat(64),
    }]);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-summary",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-summary",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    if (!unitLease) throw new Error("Expected work-unit lease");
    await repository.saveWorkUnitResult(
      review.id,
      reviewLease.leaseToken,
      "unit-summary",
      unitLease.leaseToken,
      [],
      [{
        path: "src/index.ts",
        summary: "Updates the application entry point.",
        instructionPaths: Object.freeze(["AGENTS.md"]),
        instructionBundleHash: "b".repeat(64),
      }],
      { overview: "Updates startup behavior.", changes: Object.freeze(["Updates the entry point."]) },
    );
    expect((await repository.listFiles(review.id))[0]).to.include({
      summary: "Updates the application entry point.",
      instructionBundleHash: "b".repeat(64),
    });
    expect((await repository.listWorkUnits(review.id))[0]?.summary?.overview)
      .to.equal("Updates startup behavior.");

    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "validating",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    const firstReport = await repository.saveReportIfAbsent(review.id, reviewLease.leaseToken, {
      overview: "First persisted overview.",
      changes: Object.freeze(["First change.", "Second change.", "Third change."]),
      version: 1,
      generatedAt: new Date("2026-07-20T00:00:02Z"),
    });
    const recovered = await repository.saveReportIfAbsent(review.id, reviewLease.leaseToken, {
      overview: "Must not replace the persisted overview.",
      changes: Object.freeze(["Replacement one.", "Replacement two.", "Replacement three."]),
      version: 1,
      generatedAt: new Date("2026-07-20T00:00:03Z"),
    });
    expect(firstReport.overview).to.equal("First persisted overview.");
    expect(recovered.overview).to.equal("First persisted overview.");
  });

  it("invalidates a preserved file summary when its repository instructions change", async () => {
    const review = await createReview(19);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    const manifest = {
      path: "src/index.ts",
      status: "modified" as const,
      additions: 1,
      deletions: 1,
      changes: 2,
      eligible: true,
      contentHash: "a".repeat(64),
      instructionPaths: Object.freeze(["AGENTS.md"]),
      instructionBundleHash: "b".repeat(64),
    };
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [manifest]);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-instructions",
      ordinal: 0,
      filePaths: Object.freeze([manifest.path]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-instructions",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    if (!unitLease) throw new Error("Expected work-unit lease");
    await repository.saveWorkUnitResult(
      review.id,
      reviewLease.leaseToken,
      "unit-instructions",
      unitLease.leaseToken,
      [{
        severity: "medium",
        origin: "review",
        title: "Example finding",
        explanation: "The changed behavior can fail.",
        confidence: 0.9,
        location: { kind: "file", path: manifest.path },
        evidence: [{
          path: manifest.path,
          revision: "head",
          startLine: 1,
          endLine: 1,
          contentHash: manifest.contentHash,
        }],
      }],
      [{
        path: manifest.path,
        summary: "Updates the application entry point.",
        instructionPaths: manifest.instructionPaths,
        instructionBundleHash: manifest.instructionBundleHash,
      }],
      { overview: "Updates startup behavior.", changes: Object.freeze(["Updates the entry point."]) },
    );
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "validating",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.saveReportIfAbsent(review.id, reviewLease.leaseToken, {
      overview: "Persisted overview.",
      changes: Object.freeze(["Persisted change."]),
      version: 1,
      generatedAt: new Date("2026-07-20T00:00:02Z"),
    });

    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [{
      ...manifest,
      instructionBundleHash: "c".repeat(64),
    }]);

    const [file] = await repository.listFiles(review.id);
    expect(file?.summary).to.be.undefined;
    expect(file?.reviewedAt).to.be.undefined;
    expect(file?.instructionBundleHash).to.equal("c".repeat(64));
    expect(await repository.listWorkUnits(review.id)).to.deep.equal([]);
    expect(await repository.listFindings(review.id)).to.deep.equal([]);
    expect(await repository.getReport(review.id)).to.be.undefined;
    expect((await repository.get(review.id))?.coverageStatus).to.equal("partial");
  });

  it("invalidates reviewed markers whenever the source manifest changes", async () => {
    const review = await createReview(20);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    const manifest = {
      path: "src/index.ts",
      status: "modified" as const,
      additions: 1,
      deletions: 1,
      changes: 2,
      patch: "@@ -1 +1 @@\n-old\n+new",
      eligible: true,
      contentHash: "a".repeat(64),
      instructionPaths: Object.freeze(["AGENTS.md"]),
      instructionBundleHash: "b".repeat(64),
    };
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [manifest]);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-manifest",
      ordinal: 0,
      filePaths: Object.freeze([manifest.path]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-manifest",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    if (!unitLease) throw new Error("Expected work-unit lease");
    await repository.saveWorkUnitResult(
      review.id,
      reviewLease.leaseToken,
      "unit-manifest",
      unitLease.leaseToken,
      [],
      [{
        path: manifest.path,
        summary: "Updates the application entry point.",
        instructionPaths: manifest.instructionPaths,
        instructionBundleHash: manifest.instructionBundleHash,
      }],
      { overview: "Updates startup behavior.", changes: Object.freeze(["Updates the entry point."]) },
    );

    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [{
      ...manifest,
      additions: 2,
      changes: 3,
      patch: "@@ -1 +1,2 @@\n-old\n+new\n+another",
    }]);

    const [file] = await repository.listFiles(review.id);
    expect(file?.summary).to.be.undefined;
    expect(file?.reviewedAt).to.be.undefined;
    expect(await repository.listWorkUnits(review.id)).to.deep.equal([]);
    expect((await repository.get(review.id))?.coverageStatus).to.equal("partial");
  });

  it("rejects a stale work-unit result before it can overwrite file summaries", async () => {
    const review = await createReview(14);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.replaceSourceManifest(review.id, reviewLease.leaseToken, [{
      path: "src/index.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      changes: 2,
      eligible: true,
      contentHash: "a".repeat(64),
    }]);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-stale-summary",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    const staleLease = await repository.leaseWorkUnit(
      review.id,
      "unit-stale-summary",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      1_000,
      5,
    );
    const currentLease = await repository.leaseWorkUnit(
      review.id,
      "unit-stale-summary",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:02Z"),
      60_000,
      5,
    );
    if (!staleLease || !currentLease) throw new Error("Expected reassigned work-unit leases");
    await repository.saveWorkUnitResult(
      review.id,
      reviewLease.leaseToken,
      "unit-stale-summary",
      currentLease.leaseToken,
      [],
      [{
        path: "src/index.ts",
        summary: "Current worker summary.",
        instructionPaths: Object.freeze([]),
        instructionBundleHash: "b".repeat(64),
      }],
      { overview: "Current overview.", changes: Object.freeze(["Current change."]) },
    );

    let failure: unknown;
    try {
      await repository.saveWorkUnitResult(
        review.id,
        reviewLease.leaseToken,
        "unit-stale-summary",
        staleLease.leaseToken,
        [],
        [{
          path: "src/index.ts",
          summary: "Stale worker summary.",
          instructionPaths: Object.freeze([]),
          instructionBundleHash: "b".repeat(64),
        }],
        { overview: "Stale overview.", changes: Object.freeze(["Stale change."]) },
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.equal("Code-review work-unit lease was lost");
    expect((await repository.listFiles(review.id))[0]?.summary).to.equal("Current worker summary.");
    expect((await repository.listWorkUnits(review.id))[0]?.summary?.overview).to.equal("Current overview.");
  });

  it("claims cancellation atomically and rejects stale review, unit, and publication leases", async () => {
    const review = await createReview(15);
    const reviewLease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!reviewLease) throw new Error("Expected review lease");
    expect(await repository.transition(
      review.id,
      reviewLease.leaseToken,
      "loading_source",
      activeLeaseTime(reviewLease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, reviewLease.leaseToken, [{
      id: "unit-cancelled",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    const unitLease = await repository.leaseWorkUnit(
      review.id,
      "unit-cancelled",
      reviewLease.leaseToken,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
      5,
    );
    const publication = await repository.claimPublication(
      review.id,
      "review",
      review.id,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
    );
    if (!unitLease || publication.status !== "claimed") throw new Error("Expected active leases");

    expect(await repository.claimCancellation(review.id)).to.equal(true);
    expect((await repository.get(review.id))?.status).to.equal("cancelling");
    expect((await repository.listWorkUnits(review.id))[0]?.status).to.equal("cancelled");
    expect(await repository.heartbeat(
      review.id,
      reviewLease.leaseToken,
      new Date("2026-07-20T00:01:00Z"),
    )).to.equal(false);
    expect(await repository.completePublication(
      review.id,
      "review",
      review.id,
      publication.leaseToken,
      undefined,
      "https://example.test/review",
    )).to.equal(false);

    let staleResult: unknown;
    try {
      await repository.saveWorkUnitResult(
        review.id,
        reviewLease.leaseToken,
        "unit-cancelled",
        unitLease.leaseToken,
        [],
        [],
        { overview: "Stale result.", changes: ["Stale result."] },
      );
    } catch (error) {
      staleResult = error;
    }
    expect((staleResult as Error).message).to.equal("Code-review parent lease was lost");

    const cancellationLease = await repository.leaseNext(new Date(), 60_000, 5);
    expect(cancellationLease?.review.status).to.equal("cancelling");
    if (!cancellationLease) throw new Error("Expected cancellation lease");
    expect(await repository.completeCancellation(
      review.id,
      cancellationLease.leaseToken,
    )).to.equal(true);
    expect((await repository.get(review.id))?.status).to.equal("cancelled");
  });

  it("renews and completes an active review only for its lease holder", async () => {
    // SQLite checks lease expiry against its own clock.
    sinon.restore();
    const review = await createReview(154);
    const lease = await repository.leaseNext(new Date(), 60_000, 5);
    if (!lease || lease.review.id !== review.id) throw new Error("Expected an active review lease");

    const extendedExpiry = new Date(lease.leaseExpiresAt.getTime() + 60_000);
    expect(await repository.heartbeat(review.id, "wrong-token", extendedExpiry)).to.equal(false);
    expect(await repository.heartbeat(review.id, lease.leaseToken, extendedExpiry)).to.equal(true);
    const row = await knex("code_reviews").where({ id: review.id }).first("leaseExpiresAt");
    expect(new Date(row.leaseExpiresAt).getTime()).to.equal(extendedExpiry.getTime());

    expect(await repository.transition(review.id, lease.leaseToken, "publishing")).to.equal(true);
    const reviewUrl = "https://example.test/reviews/154";
    expect(await repository.complete(review.id, "wrong-token", reviewUrl)).to.equal(false);
    expect(await repository.complete(review.id, lease.leaseToken, reviewUrl)).to.equal(true);
    expect(await repository.get(review.id)).to.deep.include({
      status: "completed",
      coverageStatus: "complete",
      reviewUrl,
    });
  });

  it("rejects a heartbeat after the persisted review lease expires", async () => {
    sinon.restore();
    const review = await createReview(151);
    const lease = await repository.leaseNext(
      new Date(Date.now() - 120_000),
      1_000,
      5,
    );
    if (!lease || lease.review.id !== review.id) throw new Error("Expected expired review lease");

    expect(await repository.heartbeat(
      review.id,
      lease.leaseToken,
      new Date(Date.now() + 60_000),
    )).to.equal(false);
  });

  it("rejects workflow transitions after the persisted review lease expires", async () => {
    const review = await createReview(152);
    const lease = await repository.leaseNext(
      new Date(Date.now() - 120_000),
      1_000,
      5,
    );
    if (!lease || lease.review.id !== review.id) throw new Error("Expected expired review lease");

    expect(await repository.transition(
      review.id,
      lease.leaseToken,
      "loading_source",
    )).to.equal(false);
    expect((await repository.get(review.id))?.status).to.equal("queued");
  });

  it("rejects completion after the persisted review lease expires", async () => {
    sinon.restore();
    const review = await createReview(153);
    const lease = await repository.leaseNext(
      new Date(Date.now() - 120_000),
      1_000,
      5,
    );
    if (!lease || lease.review.id !== review.id) throw new Error("Expected expired review lease");
    await knex("code_reviews").where({ id: review.id }).update({ status: "publishing" });

    expect(await repository.complete(
      review.id,
      lease.leaseToken,
      "https://example.test/reviews/expired",
    )).to.equal(false);
    expect(await repository.get(review.id)).to.deep.include({
      status: "publishing",
      coverageStatus: "partial",
    });
  });

  it("revokes child leases for direct single and bulk cancellation", async () => {
    const single = await createReview(150);
    const bulk = await createReview(151);
    await knex("code_review_work_units").insert({
      id: "single-cancel-unit",
      reviewId: single.id,
      ordinal: 0,
      filePathsJson: JSON.stringify(["src/single.ts"]),
      status: "pending",
      createdAt: knex.fn.now(),
      updatedAt: knex.fn.now(),
    });
    await knex("code_review_work_units").insert({
      id: "bulk-cancel-unit",
      reviewId: bulk.id,
      ordinal: 0,
      filePathsJson: JSON.stringify(["src/bulk.ts"]),
      status: "pending",
      createdAt: knex.fn.now(),
      updatedAt: knex.fn.now(),
    });
    const singlePublication = await repository.claimPublication(
      single.id,
      "review",
      single.id,
      new Date("2026-07-20T00:00:00Z"),
      60_000,
    );
    const bulkPublication = await repository.claimPublication(
      bulk.id,
      "review",
      bulk.id,
      new Date("2026-07-20T00:00:00Z"),
      60_000,
    );
    if (singlePublication.status !== "claimed" || bulkPublication.status !== "claimed") {
      throw new Error("Expected active publication claims");
    }

    expect(await repository.cancel(single.id)).to.equal(true);
    expect(await repository.cancelMany([bulk.id])).to.equal(1);

    expect(await knex("code_review_work_units").where({ id: "single-cancel-unit" }).first()).to.include({
      status: "cancelled",
      errorCode: "review_cancelled",
    });
    expect(await knex("code_review_work_units").where({ id: "bulk-cancel-unit" }).first()).to.include({
      status: "cancelled",
      errorCode: "review_cancelled",
    });
    expect(await repository.completePublication(
      single.id,
      "review",
      single.id,
      singlePublication.leaseToken,
    )).to.equal(false);
    expect(await repository.completePublication(
      bulk.id,
      "review",
      bulk.id,
      bulkPublication.leaseToken,
    )).to.equal(false);
  });

  it("leases durable failure settlement before making a review terminal", async () => {
    const review = await createReview(18);
    const reviewLease = await repository.leaseNext(
      new Date("2026-07-20T00:00:00Z"),
      60_000,
      5,
    );
    if (!reviewLease) throw new Error("Expected review lease");

    expect(await repository.beginFailure(
      review.id,
      reviewLease.leaseToken,
      "provider_unavailable",
    )).to.equal(true);
    expect((await repository.get(review.id))?.status).to.equal("failing");

    const failureLease = await repository.leaseNext(new Date(), 60_000, 5);
    expect(failureLease?.review.status).to.equal("failing");
    expect(failureLease?.review.errorCode).to.equal("provider_unavailable");
    if (!failureLease) throw new Error("Expected failure-settlement lease");

    expect(await repository.completeFailure(
      review.id,
      failureLease.leaseToken,
      "failure_check_unsettled",
    )).to.equal(true);
    expect(await repository.get(review.id)).to.include({
      status: "failed",
      errorCode: "failure_check_unsettled",
    });
  });

  it("rejects report persistence after the review lease is lost", async () => {
    const review = await createReview(16);
    const lease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!lease) throw new Error("Expected review lease");
    for (const status of ["loading_source", "reviewing", "validating"] as const) {
      expect(await repository.transition(
        review.id,
        lease.leaseToken,
        status,
        activeLeaseTime(lease),
      )).to.equal(true);
    }

    let failure: unknown;
    try {
      await repository.saveReportIfAbsent(review.id, "stale-lease", {
        overview: "Stale overview.",
        changes: Object.freeze(["Stale change."]),
        version: 1,
        generatedAt: new Date(),
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("Code-review report lease was lost before persistence");
    expect(await repository.getReport(review.id)).to.be.undefined;
  });

  it("routes an active review with a remote Check through durable supersession cancellation", async () => {
    const review = await createReview(17);
    await repository.setCheckRun(review.id, "check-17");
    const lease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 60_000, 5);
    if (!lease) throw new Error("Expected review lease");
    for (const status of ["loading_source", "reviewing"] as const) {
      expect(await repository.transition(
        review.id,
        lease.leaseToken,
        status,
        activeLeaseTime(lease),
      )).to.equal(true);
    }
    expect(await repository.transition(
      review.id,
      lease.leaseToken,
      "loading_source",
      activeLeaseTime(lease),
    )).to.equal(true);
    await repository.createWorkUnits(review.id, lease.leaseToken, [{
      id: "superseded-unit",
      ordinal: 0,
      filePaths: Object.freeze(["src/index.ts"]),
      status: "pending",
    }]);
    expect(await repository.transition(
      review.id,
      lease.leaseToken,
      "reviewing",
      activeLeaseTime(lease),
    )).to.equal(true);
    const workUnitLease = await repository.leaseWorkUnit(
      review.id,
      "superseded-unit",
      lease.leaseToken,
      new Date("2026-07-20T00:00:00.500Z"),
      60_000,
      5,
    );
    if (!workUnitLease) throw new Error("Expected work-unit lease");
    for (const status of ["validating", "publishing"] as const) {
      expect(await repository.transition(
        review.id,
        lease.leaseToken,
        status,
        activeLeaseTime(lease),
      )).to.equal(true);
    }
    const publication = await repository.claimPublication(
      review.id,
      "review",
      review.id,
      new Date("2026-07-20T00:00:01Z"),
      60_000,
    );
    if (publication.status !== "claimed") throw new Error("Expected publication claim");

    const rerun = await repository.createOrRecover({
      repository: settings,
      pullRequestNumber: 17,
      baseRevision: review.revision.baseRevision,
      headRevision: review.revision.headRevision,
      mergeBaseRevision: review.revision.mergeBaseRevision,
      policyHash: review.effectivePolicyHash,
      rerun: true,
    });

    expect(rerun.id).not.to.equal(review.id);
    expect(await repository.get(review.id)).to.deep.include({
      status: "cancelling",
      supersededByReviewId: rerun.id,
      checkRunId: "check-17",
    });
    expect(await knex("code_review_work_units").where({ id: "superseded-unit" }).first())
      .to.include({ status: "cancelled", leaseToken: null, errorCode: "review_superseded" });
    expect(await repository.confirmReviewPublicationAuthority(
      review.id,
      lease.leaseToken,
      publication.leaseToken,
      new Date("2026-07-20T00:00:02Z"),
    )).to.equal(false);
    expect(await repository.completePublication(
      review.id,
      "review",
      review.id,
      publication.leaseToken,
      undefined,
      "https://example.test/stale-review",
      lease.leaseToken,
    )).to.equal(false);
  });

  it("rejects publication after the parent review lease expires", async () => {
    const review = await createReview(19);
    const lease = await repository.leaseNext(new Date("2026-07-20T00:00:00Z"), 1_000, 5);
    if (!lease) throw new Error("Expected review lease");
    for (const status of ["loading_source", "reviewing", "validating", "publishing"] as const) {
      expect(await repository.transition(
        review.id,
        lease.leaseToken,
        status,
        activeLeaseTime(lease),
      )).to.equal(true);
    }
    const publication = await repository.claimPublication(
      review.id,
      "review",
      review.id,
      new Date("2026-07-20T00:00:00.500Z"),
      5_000,
    );
    if (publication.status !== "claimed") throw new Error("Expected publication claim");

    expect(await repository.confirmReviewPublicationAuthority(
      review.id,
      lease.leaseToken,
      publication.leaseToken,
      new Date("2026-07-20T00:00:01.001Z"),
    )).to.equal(false);
  });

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

  function activeLeaseTime(lease: { readonly leaseExpiresAt: Date }): Date {
    return new Date(lease.leaseExpiresAt.getTime() - 1);
  }

  async function createReview(pullRequestNumber: number) {
    const review = await repository.createOrRecover({
      repository: settings,
      pullRequestNumber,
      baseRevision: "4".repeat(40),
      headRevision: "5".repeat(40),
      mergeBaseRevision: "6".repeat(40),
      policyHash: computeCodeReviewPolicyHash(policy),
      rerun: false,
    });
    await repository.setCheckRun(review.id, `check-${pullRequestNumber}`);
    return Object.freeze({ ...review, checkRunId: `check-${pullRequestNumber}` });
  }
});
