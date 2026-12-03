import type {
  CodeReviewRepository,
  CodeReviewRepositorySettings,
} from "../../domain/ports/CodeReviewRepository.js";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";

export async function settleFailedCheckPublication(input: {
  readonly repository: CodeReviewRepository;
  readonly github: GitHubCodeReviewGateway;
  readonly settings: CodeReviewRepositorySettings;
  readonly reviewId: string;
  readonly publicationLeaseToken: string;
  readonly checkRunId?: string;
  readonly summary: string;
  readonly failure: unknown;
}): Promise<void> {
  let publicationCompleted: boolean | undefined;
  let publicationError: unknown;
  try {
    publicationCompleted = await input.repository.completePublication(
      input.reviewId,
      "check",
      input.reviewId,
      input.publicationLeaseToken,
      input.checkRunId,
    );
  } catch (error) {
    publicationError = error;
  }

  if (publicationCompleted === false) return;
  if (publicationCompleted === undefined) {
    throw new AggregateError(
      [input.failure, ...flattenAggregateErrors(publicationError)],
      "Code-review request failed and its publication intent could not be terminalized",
      { cause: input.failure },
    );
  }

  const operations: Array<() => Promise<unknown>> = [];
  operations.push(() => input.repository.fail(input.reviewId, undefined, "check_creation_failed"));
  if (input.checkRunId) {
    operations.push(() => input.github.completeCheck({
      settings: input.settings,
      checkRunId: input.checkRunId!,
      conclusion: "action_required",
      summary: input.summary,
    }));
  }

  const results = await Promise.allSettled(operations.map(operation =>
    Promise.resolve().then(operation)));
  const cleanupErrors = [
    ...results.flatMap(result =>
      result.status === "rejected" ? flattenAggregateErrors(result.reason) : []),
  ];
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      [input.failure, ...cleanupErrors],
      "Code-review request failed and one or more cleanup operations also failed",
      { cause: input.failure },
    );
  }
}

function flattenAggregateErrors(error: unknown): readonly unknown[] {
  return error instanceof AggregateError ? error.errors.flatMap(flattenAggregateErrors) : [error];
}
