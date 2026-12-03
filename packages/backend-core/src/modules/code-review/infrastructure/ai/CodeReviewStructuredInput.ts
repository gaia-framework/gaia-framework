const CODE_REVIEW_JSON_INPUT_PREFIX =
  "Respond with exactly one JSON object that follows the trusted output schema.";

export function createCodeReviewStructuredInput(serializedEvidence: string): string {
  return `${CODE_REVIEW_JSON_INPUT_PREFIX}\n${serializedEvidence}`;
}
