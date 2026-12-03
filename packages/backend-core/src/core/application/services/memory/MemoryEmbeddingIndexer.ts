import { MemoryEmbeddingProjectionLease } from "../../../domain/models/memories/MemoryEmbeddingProjection.js";

export interface MemoryEmbeddingIndexer {
  index(lease: MemoryEmbeddingProjectionLease, abortSignal?: AbortSignal): Promise<boolean>;
}
