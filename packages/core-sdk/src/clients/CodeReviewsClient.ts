import { createApiClientError } from "./AuthClient";
import type {
  AccessibleCodeReviewRepository,
  CodeReview,
  CodeReviewInstallation,
  CodeReviewInstallationReconciliationResult,
  CodeReviewRepositorySettings,
  SaveCodeReviewRepositoryInput,
} from "../models/code-reviews";
import type { Transport } from "../transport";
import type { RequestOptions } from "../types";

export class CodeReviewsClient {
  constructor(private readonly transport: Transport) {}

  async listInstallations(options?: RequestOptions): Promise<CodeReviewInstallation[]> {
    const response = await this.transport.request(
      "/code-reviews/admin/installations",
      { method: "GET" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to list code-review installations");
    return (await response.json()).installations;
  }

  async reconcileInstallations(
    options?: RequestOptions,
  ): Promise<CodeReviewInstallationReconciliationResult> {
    const response = await this.transport.request(
      "/code-reviews/admin/installations/reconcile",
      { method: "POST" },
      options?.token,
    );
    if (!response.ok) {
      throw await createApiClientError(response, "Failed to reconcile code-review installations");
    }
    return response.json();
  }

  async listAccessibleRepositories(
    installationId: string,
    options?: RequestOptions,
  ): Promise<AccessibleCodeReviewRepository[]> {
    const response = await this.transport.request(
      `/code-reviews/admin/installations/${encodeURIComponent(installationId)}/repositories`,
      { method: "GET" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to list accessible repositories");
    return (await response.json()).repositories;
  }

  async listRepositories(options?: RequestOptions): Promise<CodeReviewRepositorySettings[]> {
    const response = await this.transport.request(
      "/code-reviews/admin/repositories",
      { method: "GET" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to list code-review repositories");
    return (await response.json()).repositories;
  }

  async saveRepository(
    repositoryId: string,
    input: SaveCodeReviewRepositoryInput,
    options?: RequestOptions,
  ): Promise<void> {
    const response = await this.transport.request(
      `/code-reviews/admin/repositories/${encodeURIComponent(repositoryId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to save code-review repository");
  }

  async listReviews(limit = 50, options?: RequestOptions): Promise<CodeReview[]> {
    const response = await this.transport.request(
      `/code-reviews/admin/reviews?limit=${encodeURIComponent(String(limit))}`,
      { method: "GET" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to list code reviews");
    return (await response.json()).reviews;
  }

  async cancel(reviewId: string, options?: RequestOptions): Promise<void> {
    const response = await this.transport.request(
      `/code-reviews/admin/reviews/${encodeURIComponent(reviewId)}/cancel`,
      { method: "POST" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to cancel code review");
  }

  async rerun(reviewId: string, options?: RequestOptions): Promise<CodeReview> {
    const response = await this.transport.request(
      `/code-reviews/admin/reviews/${encodeURIComponent(reviewId)}/rerun`,
      { method: "POST" },
      options?.token,
    );
    if (!response.ok) throw await createApiClientError(response, "Failed to rerun code review");
    return (await response.json()).review;
  }
}
