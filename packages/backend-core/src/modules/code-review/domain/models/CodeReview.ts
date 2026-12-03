export type CodeReviewMode = "advisory" | "blocking";
export type CodeReviewCoverageStatus = "complete" | "partial";
export type CodeReviewEvidenceMode = "refetch" | "encrypted-snapshot";
export type CodeReviewVerifierPolicy = "required-for-blocking" | "always" | "disabled";

export type CodeReviewStatus =
  | "queued"
  | "loading_source"
  | "reviewing"
  | "validating"
  | "publishing"
  | "cancelling"
  | "failing"
  | "completed"
  | "failed"
  | "cancelled"
  | "superseded";

export interface CodeReviewRevision {
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly mergeBaseRevision: string;
}

export interface CodeReview {
  readonly id: string;
  readonly provider: "github";
  readonly repositoryId: string;
  readonly pullRequestNumber: number;
  readonly revision: CodeReviewRevision;
  readonly effectivePolicyHash: string;
  readonly reviewGeneration: number;
  readonly status: CodeReviewStatus;
  readonly coverageStatus: CodeReviewCoverageStatus;
  readonly mode: CodeReviewMode;
  readonly model: string;
  readonly checkRunId?: string | null;
  readonly reviewUrl?: string | null;
  readonly errorCode?: string | null;
  readonly supersededByReviewId?: string | null;
  readonly createdAt: Date;
  readonly startedAt?: Date | null;
  readonly completedAt?: Date | null;
  readonly updatedAt: Date;
}

export interface CodeReviewReport {
  readonly overview: string;
  readonly changes: readonly string[];
  readonly version: number;
  readonly generatedAt: Date;
}

export const TERMINAL_CODE_REVIEW_STATUSES = Object.freeze<readonly CodeReviewStatus[]>([
  "completed",
  "failed",
  "cancelled",
  "superseded",
]);

export function isTerminalCodeReviewStatus(status: CodeReviewStatus): boolean {
  return TERMINAL_CODE_REVIEW_STATUSES.includes(status);
}
