import { EmbeddingFailure } from "../../models/embeddings/EmbeddingFailure.js";
import { EmbeddingResult, EmbeddingSpaceDefinition } from "../../models/embeddings/EmbeddingProfile.js";

const MAX_EMBEDDING_RESULTS = 128;

export function validateEmbeddingResults(
  results: readonly EmbeddingResult[],
  expectedSpace: EmbeddingSpaceDefinition,
): EmbeddingResult[] {
  if (results.length === 0 || results.length > MAX_EMBEDDING_RESULTS) {
    throw invalidResponse("The embedding provider returned an invalid result count.");
  }

  return results.map((result, chunkIndex) => {
    if (result.space.key !== expectedSpace.key || result.embedding.length !== expectedSpace.dimension) {
      throw invalidResponse("The embedding provider returned an incompatible vector space.");
    }
    if (!result.embedding.every(Number.isFinite)) {
      throw invalidResponse("The embedding provider returned non-finite vector values.");
    }
    const normSquared = result.embedding.reduce((sum, value) => sum + value * value, 0);
    if (!Number.isFinite(normSquared) || normSquared <= 0) {
      throw invalidResponse("The embedding provider returned a zero-length vector.");
    }
    return {
      text: result.text,
      embedding: [...result.embedding],
      chunkIndex,
      space: expectedSpace,
    };
  });
}

function invalidResponse(message: string): EmbeddingFailure {
  return new EmbeddingFailure("embedding_invalid_response", message, false);
}
