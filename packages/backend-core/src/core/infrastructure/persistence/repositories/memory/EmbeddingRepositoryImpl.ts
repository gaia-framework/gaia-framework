import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../../../domain/models/embeddings/KnowledgeImport.js";
import { EmbeddingsDao } from '../../dao/EmbeddingsDao.js';
import { inject, injectable } from 'inversify';
import { SimilarEmbedding } from '../../../../domain/models/embeddings/SimilarEmbedding.js';
import { TextEmbedding } from '../../../../domain/models/embeddings/TextEmbedding.js';
import CoreTypes from '../../../di/types.js';
import { EmbeddingRepository } from '../../../../domain/ports/repositories/index.js';

@injectable()
export class EmbeddingRepositoryImpl implements EmbeddingRepository {
  constructor(
    @inject(CoreTypes.EmbeddingDao) private readonly embeddingsDao: EmbeddingsDao
  ) {
  }

  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage> {
    return this.embeddingsDao.listKnowledgeImports(userId, offset, limit);
  }

  deleteKnowledgeImport(userId: string, id: string): Promise<boolean> {
    return this.embeddingsDao.deleteKnowledgeImport(userId, id);
  }

  saveEmbeddingSet(input: Parameters<EmbeddingsDao['createSet']>[0]): Promise<TextEmbedding[]> {
    return this.embeddingsDao.createSet(input);
  }

  findSimilarEmbeddingsInGeneration(input: Parameters<EmbeddingsDao['findSimilarInGeneration']>[0]): Promise<SimilarEmbedding[]> {
    return this.embeddingsDao.findSimilarInGeneration(input);
  }

  getGenerationCoverage(generationId: string, userId: string): Promise<{ requiredCount: number; readyCount: number; failedCount: number }> {
    return this.embeddingsDao.getGenerationCoverage(generationId, userId);
  }

  reconcileGeneration(generationId: string, userId: string, embeddingSpaceKey: string, limit: number): Promise<number> {
    return this.embeddingsDao.reconcileGeneration(generationId, userId, embeddingSpaceKey, limit);
  }

  claimPendingGeneration(input: Parameters<EmbeddingsDao['claimPendingGeneration']>[0]) {
    return this.embeddingsDao.claimPendingGeneration(input);
  }

  completeGenerationProjection(input: Parameters<EmbeddingsDao['completeGenerationProjection']>[0]) {
    return this.embeddingsDao.completeGenerationProjection(input);
  }

  failGenerationProjection(input: Parameters<EmbeddingsDao['failGenerationProjection']>[0]) {
    return this.embeddingsDao.failGenerationProjection(input);
  }

  getReadyGenerationSample(generationId: string, userId: string) {
    return this.embeddingsDao.getReadyGenerationSample(generationId, userId);
  }

  validateGenerationSelfRetrieval(generationId: string, userId: string, metric: Parameters<EmbeddingsDao['validateGenerationSelfRetrieval']>[2]) {
    return this.embeddingsDao.validateGenerationSelfRetrieval(generationId, userId, metric);
  }

  async saveEmbedding(
    text: string,
    embedding: number[],
    userId: string,
    chunkIndex?: number,
    chunkGroupId?: string,
    model?: string,
    sourceName?: string
  ): Promise<TextEmbedding> {
    return this.embeddingsDao.create({
      text,
      embedding,
      userId,
      chunkIndex,
      chunkGroupId,
      model,
      ...(sourceName === undefined ? {} : { sourceName }),
    });
  }

  async findSimilarEmbeddings(embedding: number[], k: number, userId: string, contextScope?: ContextScope): Promise<SimilarEmbedding[]> {
    return this.embeddingsDao.findSimilar(embedding, k, userId, contextScope);
  }
}
