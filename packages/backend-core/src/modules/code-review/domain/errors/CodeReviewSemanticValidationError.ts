export type CodeReviewSemanticValidationCode =
  | "canonical_source"
  | "file_summary_content"
  | "file_summary_coverage"
  | "finding_evidence"
  | "finding_location"
  | "finding_shape"
  | "instruction_audit"
  | "unspecified"
  | "work_unit_summary";

export class CodeReviewSemanticValidationError extends Error {
  readonly code = "code_review_semantic_validation_failed";

  constructor(
    readonly validationCode: Exclude<CodeReviewSemanticValidationCode, "unspecified">,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CodeReviewSemanticValidationError";
  }
}

export function resolveCodeReviewSemanticValidationCode(
  error: unknown,
): CodeReviewSemanticValidationCode {
  return error instanceof CodeReviewSemanticValidationError
    ? error.validationCode
    : "unspecified";
}
