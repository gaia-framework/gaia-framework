import { TextEmbeddingChunk } from "../../models/embeddings/TextEmbedding.js";

export function combineMemoryEmbeddingChunks(chunks: readonly TextEmbeddingChunk[]): number[] {
  if (chunks.length === 0) {
    throw new Error("Embedding provider returned no vectors");
  }

  const dimension = chunks[0].embedding.length;
  if (dimension === 0) {
    throw new Error("Embedding provider returned an empty vector");
  }

  const mean = new Array<number>(dimension).fill(0);
  for (const chunk of chunks) {
    if (chunk.embedding.length !== dimension) {
      throw new Error("Embedding provider returned vectors with inconsistent dimensions");
    }

    chunk.embedding.forEach((value, index) => {
      if (!Number.isFinite(value)) {
        throw new Error("Embedding provider returned a non-finite vector value");
      }
      mean[index] += value / chunks.length;
    });
  }

  const magnitude = Math.sqrt(mean.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    throw new Error("Embedding provider returned a zero-magnitude vector");
  }

  return mean.map(value => value / magnitude);
}
