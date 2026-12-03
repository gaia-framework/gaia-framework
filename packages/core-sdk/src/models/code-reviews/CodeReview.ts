export type CodeReviewMode = "advisory" | "blocking";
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

export interface CodeReviewLimits {
  maximumChangedFiles: number;
  maximumFileBytes: number;
  maximumFetchedSourceBytes: number;
  maximumChangedLines: number;
  maximumEvidenceTokensPerWorkUnit: number;
  maximumFilesPerWorkUnit: number;
  maximumAgentAttempts: number;
  maximumAgentOutputTokens: number;
  maximumFindings: number;
  maximumInlineComments: number;
  maximumRepositoryInstructionBytes: number;
  maximumRepositoryInstructionTotalBytes: number;
  maximumRepositoryInstructionDepth: number;
  maximumRepositoryInstructionCandidates: number;
  maximumReportInputTokens: number;
  maximumReviewBodyCharacters: number;
  maximumSuggestionLines: number;
  maximumSuggestionBytes: number;
}

export interface CodeReviewPolicy {
  version: number;
  mode: CodeReviewMode;
  model: string;
  evidenceMode: "refetch" | "encrypted-snapshot";
  verifier: "required-for-blocking" | "always" | "disabled";
  limits: CodeReviewLimits;
  generatedPathPatterns: string[];
}

export interface CodeReviewRepositorySettings {
  repositoryId: string;
  owner: string;
  name: string;
  installationId: string;
  appProfile: string;
  enabled: boolean;
  executionServiceUserId: string;
  policy: CodeReviewPolicy;
}

export interface CodeReviewInstallation {
  appProfile: string;
  providerInstallationId: string;
  providerAccountId: string;
  providerAccountLogin: string;
  providerAccountType: string;
  repositorySelection: "all" | "selected";
  permissions: Record<string, string>;
  status: "active" | "suspended" | "deleted";
  statusChangedAt?: string;
  installedAt: string;
  suspendedAt?: string | null;
  deletedAt?: string | null;
  lastVerifiedAt?: string | null;
}

export interface CodeReviewInstallationReconciliationResult {
  activeCount: number;
  unavailableCount: number;
}

export interface AccessibleCodeReviewRepository {
  repositoryId: string;
  owner: string;
  name: string;
  private: boolean;
}

export interface CodeReview {
  id: string;
  provider: "github";
  repositoryId: string;
  pullRequestNumber: number;
  revision: {
    baseRevision: string;
    headRevision: string;
    mergeBaseRevision: string;
  };
  effectivePolicyHash: string;
  reviewGeneration: number;
  status: CodeReviewStatus;
  coverageStatus: "complete" | "partial";
  mode: CodeReviewMode;
  model: string;
  checkRunId?: string | null;
  reviewUrl?: string | null;
  errorCode?: string | null;
  supersededByReviewId?: string | null;
  createdAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  updatedAt: string;
}

export interface SaveCodeReviewRepositoryInput {
  owner: string;
  name: string;
  installationId: string;
  enabled: boolean;
  executionServiceUserId: string;
  policy?: CodeReviewPolicy;
}
