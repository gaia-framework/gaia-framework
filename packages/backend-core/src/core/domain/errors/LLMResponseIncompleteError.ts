export class LLMResponseIncompleteError extends Error {
  readonly code = "EGAIA_LLM_RESPONSE_INCOMPLETE";

  get outputLimitReached(): boolean {
    return this.reason === "max_output_tokens" || this.reason === "anthropic_max_tokens" || this.reason === "length";
  }

  constructor(readonly reason: string) {
    super(`LLM response did not complete: ${reason}`);
    this.name = "LLMResponseIncompleteError";
  }
}
