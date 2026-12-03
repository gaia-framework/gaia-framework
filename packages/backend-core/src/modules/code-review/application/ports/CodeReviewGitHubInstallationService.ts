export type CodeReviewGitHubInstallationStatus = "active" | "suspended" | "deleted";

export interface CodeReviewGitHubInstallation {
  readonly appProfile: string;
  readonly providerInstallationId: string;
  readonly providerAccountId: string;
  readonly providerAccountLogin: string;
  readonly providerAccountType: string;
  readonly repositorySelection: "all" | "selected";
  readonly permissions: Readonly<Record<string, string>>;
  readonly status: CodeReviewGitHubInstallationStatus;
  readonly statusChangedAt: Date;
  readonly installedAt: Date;
  readonly suspendedAt?: Date | null;
  readonly deletedAt?: Date | null;
  readonly lastVerifiedAt?: Date | null;
}

export interface CodeReviewGitHubInstallationReconciliationResult {
  readonly activeCount: number;
  readonly unavailableCount: number;
}

export interface CodeReviewGitHubInstallationService {
  record(installation: CodeReviewGitHubInstallation): Promise<void>;
  requireActive(appProfile: string, installationId: string): Promise<CodeReviewGitHubInstallation>;
  requireRepositoryAccess(
    appProfile: string,
    owner: string,
    repository: string,
  ): Promise<CodeReviewGitHubInstallation>;
  list(appProfile: string): Promise<readonly CodeReviewGitHubInstallation[]>;
  reconcile(appProfile: string): Promise<CodeReviewGitHubInstallationReconciliationResult>;
}
