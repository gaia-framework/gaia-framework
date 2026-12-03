export type EmbeddingFailureCode =
  | "embedding_configuration_error"
  | "embedding_authentication_failed"
  | "embedding_rejected"
  | "embedding_rate_limited"
  | "embedding_provider_unavailable"
  | "embedding_transport_failed"
  | "embedding_timeout"
  | "embedding_cancelled"
  | "embedding_invalid_response";

export class EmbeddingFailure extends Error {
  constructor(
    readonly code: EmbeddingFailureCode,
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "EmbeddingFailure";
  }
}
