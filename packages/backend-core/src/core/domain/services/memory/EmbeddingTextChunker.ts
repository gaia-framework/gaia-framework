import { EmbeddingFailure } from "../../models/embeddings/EmbeddingFailure.js";

export const EMBEDDING_CHUNKER_VERSION = 1;

export const MAX_EMBEDDING_INPUT_CHARACTERS = 1_000_000;
const MAX_CHUNK_CHARACTERS = 24_000;
const CHUNK_OVERLAP_CHARACTERS = 600;

export interface EmbeddingTextChunk {
  readonly index: number;
  readonly text: string;
}

export function chunkEmbeddingText(input: string): readonly EmbeddingTextChunk[] {
  if (input.length === 0) throw new EmbeddingFailure("embedding_rejected", "Embedding text cannot be empty.", false);
  if (input.length > MAX_EMBEDDING_INPUT_CHARACTERS) {
    throw new EmbeddingFailure("embedding_rejected", "Embedding text exceeds the maximum supported length.", false);
  }

  const chunks: EmbeddingTextChunk[] = [];
  const step = MAX_CHUNK_CHARACTERS - CHUNK_OVERLAP_CHARACTERS;
  for (let offset = 0; offset < input.length; offset += step) {
    chunks.push({ index: chunks.length, text: input.slice(offset, offset + MAX_CHUNK_CHARACTERS) });
  }
  return chunks;
}
