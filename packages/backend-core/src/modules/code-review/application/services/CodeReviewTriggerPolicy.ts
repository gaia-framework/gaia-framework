import type { VerifiedGitHubActionsIdentity } from "../ports/GitHubActionsOidcVerifier.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

const SUPPORTED_PULL_REQUEST_ACTIONS = new Set([
  "opened",
  "synchronize",
  "reopened",
  "ready_for_review",
  "converted_to_draft",
  "closed",
  "edited",
]);

const MANUAL_RERUN_ACTION = "manual_rerun";
const DEPENDABOT_LOGIN = "dependabot[bot]";

export function isAutomaticallyExcludedPullRequestAuthor(
  authorLogin: string,
  identity: VerifiedGitHubActionsIdentity,
): boolean {
  return identity.eventName === "pull_request_target"
    && authorLogin.toLocaleLowerCase("en-US") === DEPENDABOT_LOGIN;
}

export function resolveCodeReviewTrigger(input: {
  readonly identity: VerifiedGitHubActionsIdentity;
  readonly eventAction: string;
  readonly explicitRerun?: boolean;
}): { readonly rerun: boolean } {
  if (input.identity.eventName === "workflow_dispatch") {
    if (input.eventAction !== MANUAL_RERUN_ACTION) {
      throw new CodeReviewValidationError("Unsupported manual code-review action");
    }
    return Object.freeze({ rerun: true });
  }
  if (
    input.identity.eventName !== "pull_request_target"
    || !SUPPORTED_PULL_REQUEST_ACTIONS.has(input.eventAction)
  ) {
    throw new CodeReviewValidationError("Unsupported pull-request event action");
  }
  return Object.freeze({
    rerun: input.identity.workflowRunAttempt > 1 || input.explicitRerun === true,
  });
}
