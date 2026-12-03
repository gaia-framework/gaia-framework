export class LLMResponseIncompleteError extends Error {
  readonly code = "EGAIA_LLM_RESPONSE_INCOMPLETE";

  constructor(readonly reason: string) {
    super(`LLM response did not complete: ${reason}`);
    this.name = "LLMResponseIncompleteError";
  }
}
