import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../../models/embeddings/KnowledgeImport.js";
import { SimilarEmbedding } from "../../../models/embeddings/SimilarEmbedding.js";
import { TextEmbedding } from "../../../models/embeddings/TextEmbedding.js";
import type { CanonicalEmbeddingChunkWrite, EmbeddingProjectionLease, ReadyEmbeddingProjectionSample } from "../../../models/embeddings/EmbeddingProjectionWrite.js";
import type { EmbeddingMetric } from "../../../models/embeddings/EmbeddingProfile.js";

/**
 * Interface representing a repository for managing text embeddings.
 */
export interface EmbeddingRepository {
  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage>;
  deleteKnowledgeImport(userId: string, id: string): Promise<boolean>;

  saveEmbeddingSet(input: {
    userId: string;
    chunkGroupId: string;
    projectId?: string | null;
    sourceName?: string;
    activeGenerationId: string;
    chunks: readonly CanonicalEmbeddingChunkWrite[];
  }): Promise<TextEmbedding[]>;

  findSimilarEmbeddingsInGeneration(input: {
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
  /**
   * Saves a text embedding to the repository.
   * 
   * @param text - The text associated with the embedding.
   * @param embedding - The numerical representation of the text.
   * @param userId - Optional user identifier associated with the embedding.
   * @returns A promise that resolves to the saved TextEmbedding.
   */
  saveEmbedding(
    text: string,
    embedding: number[],
    userId: string,
    chunkIndex?: number,
    chunkGroupId?: string,
    model?: string,
    sourceName?: string
  ): Promise<TextEmbedding>;

  /**
   * Finds embeddings similar to the provided embedding.
   * 
   * @param embedding - The numerical representation to compare against.
   * @param k - The number of similar embeddings to retrieve.
   * @returns A promise that resolves to an array of SimilarEmbedding.
   */
  findSimilarEmbeddings(embedding: number[], k: number, userId: string, contextScope?: ContextScope): Promise<SimilarEmbedding[]>;
}
