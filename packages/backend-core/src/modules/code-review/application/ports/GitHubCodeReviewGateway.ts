import type {
  CodeReviewRepositorySettings,
  PersistedCodeReviewFile,
} from "../../domain/ports/CodeReviewRepository.js";
import type { ProposedCodeReviewFinding } from "../../domain/models/CodeReviewFinding.js";
import type { CodeReviewReport } from "../../domain/models/CodeReview.js";

export interface GitHubPullRequestSnapshot {
  readonly repositoryId: string;
  readonly repositoryOwner: string;
  readonly repositoryName: string;
  readonly headRepositoryId: string;
  readonly headRepositoryOwner: string;
  readonly headRepositoryName: string;
  readonly pullRequestNumber: number;
  readonly authorLogin: string;
  readonly state: "open" | "closed";
  readonly draft: boolean;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly mergeBaseRevision: string;
  readonly title: string;
  readonly body: string;
  readonly changedFileCount: number;
}

export interface GitHubChangedFile {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changes: number;
  readonly patch?: string;
  readonly blobSha: string;
}

export interface GitHubReviewSource {
  readonly path: string;
  readonly baseContent?: string;
  readonly headContent?: string;
  readonly baseBlobSha?: string;
  readonly headBlobSha?: string;
  readonly binary: boolean;
  readonly exclusionReason?: "symlink" | "submodule";
  readonly sizeBytes: number;
}

export interface GitHubSourceReadOptions {
  /** Maximum combined base/head bytes permitted before source content is downloaded. */
  readonly maximumBytes?: number;
}

export interface GitHubRepositoryInstructionSource {
  readonly path: string;
  readonly content?: string;
  readonly binary: boolean;
  readonly sizeBytes: number;
  readonly blobSha: string;
}

export interface GitHubCheckReference {
  readonly id: string;
  readonly url?: string;
}

export interface CodeReviewPublicationCoverage {
  readonly changedFileCount: number;
  readonly eligibleFileCount: number;
  readonly reviewedFileCount: number;
  readonly excludedFileCounts: Readonly<Record<string, number>>;
}

export interface GitHubCodeReviewGateway {
  listAccessibleRepositories(
    appProfile: string,
    installationId: string,
  ): Promise<readonly {
    repositoryId: string;
    owner: string;
    name: string;
    private: boolean;
  }[]>;
  getPullRequest(settings: CodeReviewRepositorySettings, pullRequestNumber: number): Promise<GitHubPullRequestSnapshot>;
  listChangedFiles(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
  ): Promise<readonly GitHubChangedFile[]>;
  readChangedFile(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    file: GitHubChangedFile,
    options?: GitHubSourceReadOptions,
  ): Promise<GitHubReviewSource>;
  readBaseRevisionInstruction(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    path: string,
    maximumBytes: number,
  ): Promise<GitHubRepositoryInstructionSource | undefined>;
  createOrRecoverCheck(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    reviewId: string,
  ): Promise<GitHubCheckReference>;
  publishReview(input: {
    settings: CodeReviewRepositorySettings;
    snapshot: GitHubPullRequestSnapshot;
    reviewId: string;
    findings: readonly ProposedCodeReviewFinding[];
    report: CodeReviewReport;
    files: readonly PersistedCodeReviewFile[];
    coverage: CodeReviewPublicationCoverage;
    checkRunId: string;
    dryRun: boolean;
  }): Promise<{ reviewUrl?: string }>;
  completeCheck(input: {
    settings: CodeReviewRepositorySettings;
    checkRunId: string;
    conclusion: "action_required" | "cancelled";
    summary: string;
  }): Promise<void>;
  cancelCheck(input: {
    settings: CodeReviewRepositorySettings;
    checkRunId: string;
    reason: "cancelled" | "superseded";
  }): Promise<void>;
}
