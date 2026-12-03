import type { CodeReview } from "../../domain/models/CodeReview.js";
import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import type {
  GitHubCodeReviewGateway,
} from "../ports/GitHubCodeReviewGateway.js";

interface CancellationDependencies {
  readonly repository: CodeReviewRepository;
  readonly github: GitHubCodeReviewGateway;
  readonly settings: CodeReviewRepositorySettings;
}

export async function cancelCodeReview(
  input: CancellationDependencies & { readonly review: CodeReview },
): Promise<boolean> {
  if (!await input.repository.claimCancellation(input.review.id)) return false;
  await completeCancelledCheck(input.github, input.settings, input.review);
  return input.repository.completeCancellation(input.review.id);
}

export async function cancelActiveCodeReviews(
  input: CancellationDependencies & {
    readonly repositoryId: string;
    readonly pullRequestNumber: number;
  },
): Promise<number> {
  const activeReviews = await input.repository.listActive(input.repositoryId, input.pullRequestNumber);
  const claimResults = await Promise.allSettled(activeReviews.map(async review => ({
    review,
    claimed: await input.repository.claimCancellation(review.id),
  })));
  const claimedReviews: CodeReview[] = [];
  let firstFailure: unknown;
  for (const result of claimResults) {
    if (result.status === "rejected") {
      firstFailure ??= result.reason;
    } else if (result.value.claimed) {
      claimedReviews.push(result.value.review);
    }
  }
  const results = await Promise.allSettled(claimedReviews.map(async review => {
    await completeCancelledCheck(input.github, input.settings, review);
    return input.repository.completeCancellation(review.id);
  }));
  let cancelled = 0;
  for (const result of results) {
    if (result.status === "rejected") firstFailure ??= result.reason;
    else if (result.value) cancelled += 1;
  }
  if (firstFailure !== undefined) throw firstFailure;
  return cancelled;
}

async function completeCancelledCheck(
  github: GitHubCodeReviewGateway,
  settings: CodeReviewRepositorySettings,
  review: CodeReview,
): Promise<void> {
  if (!review.checkRunId) return;
  await github.cancelCheck({
    settings,
    checkRunId: review.checkRunId,
    reason: review.supersededByReviewId ? "superseded" : "cancelled",
  });
}
