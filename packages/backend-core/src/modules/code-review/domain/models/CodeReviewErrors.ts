export class CodeReviewValidationError extends Error {
  readonly code = "code_review_validation_failed";
}

export class CodeReviewUnavailableError extends Error {
  readonly code = "code_review_unavailable";
}

export class CodeReviewStaleError extends Error {
  readonly code = "code_review_stale";
}

export class CodeReviewLeaseLostError extends Error {
  readonly code = "code_review_lease_lost";
}

export class CodeReviewRevisionStaleError extends Error {
  readonly code = "code_review_revision_stale";
}

export class CodeReviewPolicyChangedError extends Error {
  readonly code = "code_review_policy_changed";
}

export class CodeReviewAuthorizationError extends Error {
  readonly code = "code_review_not_authorized";
}
