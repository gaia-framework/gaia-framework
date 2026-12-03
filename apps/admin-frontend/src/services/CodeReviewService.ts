import type {
  AccessibleCodeReviewRepository,
  CodeReview,
  CodeReviewInstallation,
  CodeReviewInstallationReconciliationResult,
  CodeReviewRepositorySettings,
  GaiaFrameworkClient,
  SaveCodeReviewRepositoryInput,
} from "@gaia-framework/browser-sdk";

export class CodeReviewService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  listInstallations(): Promise<CodeReviewInstallation[]> {
    return this.client.codeReviews.listInstallations();
  }

  reconcileInstallations(): Promise<CodeReviewInstallationReconciliationResult> {
    return this.client.codeReviews.reconcileInstallations();
  }

  listAccessibleRepositories(installationId: string): Promise<AccessibleCodeReviewRepository[]> {
    return this.client.codeReviews.listAccessibleRepositories(installationId);
  }

  listRepositories(): Promise<CodeReviewRepositorySettings[]> {
    return this.client.codeReviews.listRepositories();
  }

  saveRepository(repositoryId: string, input: SaveCodeReviewRepositoryInput): Promise<void> {
    return this.client.codeReviews.saveRepository(repositoryId, input);
  }

  listReviews(): Promise<CodeReview[]> {
    return this.client.codeReviews.listReviews();
  }

  cancel(reviewId: string): Promise<void> {
    return this.client.codeReviews.cancel(reviewId);
  }

  rerun(reviewId: string): Promise<CodeReview> {
    return this.client.codeReviews.rerun(reviewId);
  }
}
