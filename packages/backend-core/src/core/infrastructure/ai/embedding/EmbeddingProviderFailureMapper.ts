import { EmbeddingFailure } from "../../../domain/models/embeddings/EmbeddingFailure.js";

interface ProviderErrorShape {
  status?: unknown;
  code?: unknown;
  name?: unknown;
}

export function mapEmbeddingProviderFailure(error: unknown): EmbeddingFailure {
  if (error instanceof EmbeddingFailure) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new EmbeddingFailure("embedding_cancelled", "Embedding generation was cancelled.", false, { cause: error });
  }

  const candidate = error as ProviderErrorShape | null;
  const status = typeof candidate?.status === "number" ? candidate.status : undefined;
  const code = typeof candidate?.code === "string" ? candidate.code : undefined;
  const name = typeof candidate?.name === "string" ? candidate.name : undefined;

  if (name === "AbortError" || code === "ABORT_ERR") {
    return new EmbeddingFailure("embedding_cancelled", "Embedding generation was cancelled.", false, { cause: error });
  }
  if (status === 401 || status === 403) {
    return new EmbeddingFailure("embedding_authentication_failed", "Embedding provider authentication failed.", false, { cause: error });
  }
  if (status === 429) {
    return new EmbeddingFailure("embedding_rate_limited", "Embedding generation is temporarily rate limited.", true, { cause: error });
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return new EmbeddingFailure("embedding_rejected", "The embedding provider rejected the request.", false, { cause: error });
  }
  if (status !== undefined && status >= 500) {
    return new EmbeddingFailure("embedding_provider_unavailable", "The embedding provider is temporarily unavailable.", true, { cause: error });
  }

  return new EmbeddingFailure("embedding_transport_failed", "Embedding generation failed.", true, { cause: error });
}
