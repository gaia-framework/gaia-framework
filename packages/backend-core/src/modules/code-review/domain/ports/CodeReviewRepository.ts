import type { CodeReview, CodeReviewReport, CodeReviewStatus } from "../models/CodeReview.js";
import type { CodeReviewPolicy } from "../models/CodeReviewPolicy.js";
import type { ProposedCodeReviewFinding } from "../models/CodeReviewFinding.js";
import type { CodeReviewFileSummary, CodeReviewWorkUnitSummary } from "../models/CodeReviewResult.js";

export interface CodeReviewRepositorySettings {
  readonly repositoryId: string;
  readonly owner: string;
  readonly name: string;
  readonly installationId: string;
  readonly appProfile: string;
  readonly enabled: boolean;
  readonly executionServiceUserId: string;
  readonly policy: CodeReviewPolicy;
}

export interface CreateOrRecoverCodeReviewInput {
  readonly repository: CodeReviewRepositorySettings;
  readonly pullRequestNumber: number;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly mergeBaseRevision: string;
  readonly policyHash: string;
  readonly rerun: boolean;
}

export interface CodeReviewTriggerIdentity {
  readonly jtiHash: string;
  readonly repositoryId: string;
  readonly runId: string;
  readonly runAttempt: number;
  readonly expiresAt: Date;
}

export interface CreateOrRecoverTriggeredCodeReviewInput extends CreateOrRecoverCodeReviewInput {
  readonly trigger: CodeReviewTriggerIdentity;
}

export interface CreateOrRecoverCheckRerunInput extends CreateOrRecoverCodeReviewInput {
  readonly sourceReviewId: string;
  readonly deliveryIdHash: string;
  readonly eventAction: "rerequested" | "requested_action";
}

export interface CodeReviewLease {
  readonly review: CodeReview;
  readonly leaseToken: string;
  readonly attemptCount: number;
  readonly leaseExpiresAt: Date;
}

export interface CodeReviewWorkUnitLease {
  readonly workUnit: PersistedCodeReviewWorkUnit;
  readonly leaseToken: string;
  readonly attemptCount: number;
}

export type CodeReviewPublicationClaim =
  | {
    readonly status: "claimed";
    readonly leaseToken: string;
  }
  | {
    readonly status: "completed";
    readonly remoteId?: string;
    readonly remoteUrl?: string;
  }
  | {
    readonly status: "busy";
  };

export interface CodeReviewRepository {
  getRepositorySettings(repositoryId: string): Promise<CodeReviewRepositorySettings | undefined>;
  listRepositorySettings(): Promise<readonly CodeReviewRepositorySettings[]>;
  saveRepositorySettings(settings: CodeReviewRepositorySettings, configuredByUserId: string): Promise<void>;
  createOrRecover(input: CreateOrRecoverCodeReviewInput): Promise<CodeReview>;
  createOrRecoverFromTrigger(input: CreateOrRecoverTriggeredCodeReviewInput): Promise<CodeReview>;
  createOrRecoverCheckRerun(input: CreateOrRecoverCheckRerunInput): Promise<CodeReview>;
  setCheckRun(reviewId: string, checkRunId: string): Promise<void>;
  claimPublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    now: Date,
    leaseDurationMs: number,
  ): Promise<CodeReviewPublicationClaim>;
  completePublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    leaseToken: string,
    remoteId?: string,
    remoteUrl?: string,
    reviewLeaseToken?: string,
  ): Promise<boolean>;
  confirmReviewPublicationAuthority(
    reviewId: string,
    reviewLeaseToken: string,
    publicationLeaseToken: string,
    now: Date,
  ): Promise<boolean>;
  abandonPublication(
    reviewId: string,
    kind: "check" | "review",
    idempotencyKey: string,
    leaseToken: string,
    errorCode: string,
  ): Promise<boolean>;
  leaseNext(now: Date, leaseDurationMs: number, maxAttempts: number): Promise<CodeReviewLease | undefined>;
  releaseReviewLease(reviewId: string, leaseToken: string): Promise<boolean>;
  heartbeat(reviewId: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean>;
  transition(
    reviewId: string,
    leaseToken: string | undefined,
    status: CodeReviewStatus,
    now?: Date,
  ): Promise<boolean>;
  replaceSourceManifest(
    reviewId: string,
    reviewLeaseToken: string,
    files: readonly PersistedCodeReviewFile[],
  ): Promise<void>;
  createWorkUnits(
    reviewId: string,
    reviewLeaseToken: string,
    units: readonly PersistedCodeReviewWorkUnit[],
  ): Promise<void>;
  listWorkUnits(reviewId: string): Promise<readonly PersistedCodeReviewWorkUnit[]>;
  leaseWorkUnit(
    reviewId: string,
    workUnitId: string,
    reviewLeaseToken: string,
    now: Date,
    leaseDurationMs: number,
    maxAttempts: number,
  ): Promise<CodeReviewWorkUnitLease | undefined>;
  saveWorkUnitResult(
    reviewId: string,
    reviewLeaseToken: string,
    workUnitId: string,
    workUnitLeaseToken: string,
    findings: readonly ProposedCodeReviewFinding[],
    fileSummaries: readonly CodeReviewFileSummary[],
    summary: CodeReviewWorkUnitSummary,
  ): Promise<number>;
  failWorkUnit(
    reviewId: string,
    workUnitId: string,
    workUnitLeaseToken: string,
    errorCode: string,
  ): Promise<void>;
  deferWorkUnit(input: {
    readonly reviewId: string;
    readonly workUnitId: string;
    readonly reviewLeaseToken: string;
    readonly workUnitLeaseToken: string;
    readonly errorCode: string;
    readonly nextAttemptAt: Date;
  }): Promise<boolean>;
  deferReview(input: {
    readonly reviewId: string;
    readonly reviewLeaseToken: string;
    readonly errorCode: string;
    readonly nextAttemptAt: Date;
    readonly resetAttemptCount?: boolean;
  }): Promise<boolean>;
  listFindings(reviewId: string): Promise<readonly ProposedCodeReviewFinding[]>;
  listFiles(reviewId: string): Promise<readonly PersistedCodeReviewFile[]>;
  getReport(reviewId: string): Promise<CodeReviewReport | undefined>;
  saveReportIfAbsent(
    reviewId: string,
    reviewLeaseToken: string,
    report: CodeReviewReport,
  ): Promise<CodeReviewReport>;
  complete(reviewId: string, leaseToken: string, reviewUrl?: string): Promise<boolean>;
  beginFailure(reviewId: string, leaseToken: string, errorCode: string): Promise<boolean>;
  completeFailure(reviewId: string, leaseToken: string, errorCode?: string): Promise<boolean>;
  fail(reviewId: string, leaseToken: string | undefined, errorCode: string): Promise<boolean>;
  claimCancellation(reviewId: string): Promise<boolean>;
  completeCancellation(reviewId: string, leaseToken?: string, errorCode?: string): Promise<boolean>;
  cancel(reviewId: string): Promise<boolean>;
  cancelMany(reviewIds: readonly string[]): Promise<number>;
  listActive(repositoryId: string, pullRequestNumber: number): Promise<readonly CodeReview[]>;
  get(reviewId: string): Promise<CodeReview | undefined>;
  getByCheckRunId(checkRunId: string): Promise<CodeReview | undefined>;
  list(limit: number): Promise<readonly CodeReview[]>;
}

export interface PersistedCodeReviewFile {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changes: number;
  readonly baseBlobSha?: string;
  readonly headBlobSha?: string;
  readonly patch?: string;
  readonly eligible: boolean;
  readonly exclusionReason?: string;
  readonly contentHash?: string;
  readonly sizeBytes?: number;
  readonly reviewedAt?: Date;
  readonly summary?: string;
  readonly instructionPaths?: readonly string[];
  readonly instructionBundleHash?: string;
}

export interface PersistedCodeReviewWorkUnit {
  readonly id: string;
  readonly ordinal: number;
  readonly filePaths: readonly string[];
  readonly status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  readonly summary?: CodeReviewWorkUnitSummary;
}
