import {
  CompleteMemoryEmbeddingProjectionInput,
  FailMemoryEmbeddingProjectionInput,
  MemoryEmbeddingProjectionLease,
  MemoryEmbeddingProjectionStats,
} from "../../../models/memories/MemoryEmbeddingProjection.js";

export interface MemoryEmbeddingProjectionRepository {
  ensureProjection(input: {
    memoryId: string;
    userId: string;
    contentHash: string;
    generationId: string;
    embeddingSpaceKey: string;
    model: string;
  }): Promise<void>;
  ensurePendingProjections(model: string, limit: number, generationId: string, embeddingSpaceKey: string, scopeKey: string): Promise<number>;
  claimPendingProjections(input: {
    model: string;
    generationId: string;
    limit: number;
    leaseDurationMs: number;
    now: Date;
  }): Promise<MemoryEmbeddingProjectionLease[]>;
  renewProjectionLease(input: {
    memoryId: string;
    generationId: string;
    model: string;
    contentHash: string;
    leaseToken: string;
    now: Date;
    leaseExpiresAt: Date;
  }): Promise<boolean>;
  completeProjection(input: CompleteMemoryEmbeddingProjectionInput): Promise<boolean>;
  failProjection(input: FailMemoryEmbeddingProjectionInput): Promise<boolean>;
  getProjectionStats(generationId: string): Promise<MemoryEmbeddingProjectionStats>;
  validateSelfRetrieval(generationId: string): Promise<boolean>;
}
