/** Sanitized provider failure; uncertain paid outcomes cannot authorize fallback. */
export class WebRetrievalProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly fallbackEligible = false,
  ) {
    super(code);
    this.name = "WebRetrievalProviderError";
  }
}
