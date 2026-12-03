export type MemoryEmbeddingProjectionStatus = "pending" | "processing" | "ready" | "failed";

export interface MemoryEmbeddingProjectionLease {
  readonly memoryId: string;
  readonly userId: string;
  readonly content: string;
  readonly contentHash: string;
  readonly generationId: string;
  readonly embeddingSpaceKey: string;
  readonly model: string;
  readonly attemptCount: number;
  readonly leaseToken: string;
  readonly recoveredLease: boolean;
}

export interface MemoryEmbeddingProjectionStats {
  readonly required?: number;
  readonly pending: number;
  readonly processing: number;
  readonly ready: number;
  readonly failed: number;
  readonly oldestPendingAt?: Date;
}

export interface CompleteMemoryEmbeddingProjectionInput {
  readonly memoryId: string;
  readonly generationId: string;
  readonly embeddingSpaceKey: string;
  readonly model: string;
  readonly contentHash: string;
  readonly leaseToken: string;
  readonly embedding: readonly number[];
  readonly dimension: number;
  readonly indexedAt: Date;
}

export interface FailMemoryEmbeddingProjectionInput {
  readonly memoryId: string;
  readonly generationId: string;
  readonly model: string;
  readonly contentHash: string;
  readonly leaseToken: string;
  readonly errorCode: string;
  readonly nextAttemptAt: Date;
  readonly failed: boolean;
}
