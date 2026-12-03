export interface EmbeddingProjectionWrite {
  readonly generationId: string;
  readonly embeddingSpaceKey: string;
  readonly model: string;
  readonly dimension: number;
  readonly embedding: readonly number[];
}

export interface CanonicalEmbeddingChunkWrite {
  readonly text: string;
  readonly chunkIndex: number;
  readonly projections: readonly EmbeddingProjectionWrite[];
}

export interface EmbeddingProjectionLease {
  readonly embeddingId: string;
  readonly generationId: string;
  readonly userId: string;
  readonly embeddingSpaceKey: string;
  readonly text: string;
  readonly contentHash: string;
  readonly leaseToken: string;
  readonly attemptCount: number;
}

export interface ReadyEmbeddingProjectionSample {
  readonly embeddingId: string;
  readonly embedding: readonly number[];
  readonly embeddingSpaceKey: string;
}
