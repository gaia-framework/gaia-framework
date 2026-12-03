import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../../domain/models/embeddings/KnowledgeImport.js";
import { SimilarEmbedding } from "../../../domain/models/embeddings/SimilarEmbedding.js";
import type { TextEmbedding } from "../../../domain/models/embeddings/TextEmbedding.js";
import type { CanonicalEmbeddingChunkWrite, EmbeddingProjectionLease, ReadyEmbeddingProjectionSample } from "../../../domain/models/embeddings/EmbeddingProjectionWrite.js";
import type { EmbeddingMetric } from "../../../domain/models/embeddings/EmbeddingProfile.js";

/**
 * Interface representing the Data Access Object (DAO) for embeddings.
 */
export interface EmbeddingsDao {
  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage>;
  deleteKnowledgeImport(userId: string, id: string): Promise<boolean>;

  createSet(input: {
    userId: string;
    chunkGroupId: string;
    projectId?: string | null;
    sourceName?: string;
    activeGenerationId: string;
    chunks: readonly CanonicalEmbeddingChunkWrite[];
  }): Promise<TextEmbedding[]>;

  findSimilarInGeneration(input: {
    contextScope?: ContextScope;
    embedding: readonly number[];
    k: number;
    userId: string;
    generationId: string;
    embeddingSpaceKey: string;
    metric: EmbeddingMetric;
  }): Promise<SimilarEmbedding[]>;

  getGenerationCoverage(generationId: string, userId: string): Promise<{ requiredCount: number; readyCount: number; failedCount: number }>;
  reconcileGeneration(generationId: string, userId: string, embeddingSpaceKey: string, limit: number): Promise<number>;
  claimPendingGeneration(input: { generationId: string; userId: string; now: Date; leaseDurationMs: number; limit: number }): Promise<readonly EmbeddingProjectionLease[]>;
  completeGenerationProjection(input: { lease: EmbeddingProjectionLease; embedding: readonly number[]; dimension: number; indexedAt: Date }): Promise<boolean>;
  failGenerationProjection(input: { lease: EmbeddingProjectionLease; errorCode: string; nextAttemptAt: Date; failed: boolean }): Promise<boolean>;
  getReadyGenerationSample(generationId: string, userId: string): Promise<ReadyEmbeddingProjectionSample | null>;
  validateGenerationSelfRetrieval(generationId: string, userId: string, metric: EmbeddingMetric): Promise<boolean>;
  create(data: {
    text: string,
    embedding: number[],
    userId: string,
    chunkIndex?: number,
    chunkGroupId?: string,
    model?: string,
    sourceName?: string
  }): Promise<any>;

  findSimilar(embedding: number[], k: number, userId: string, contextScope?: ContextScope): Promise<SimilarEmbedding[]>
}
