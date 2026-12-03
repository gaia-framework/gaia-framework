import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../../domain/models/embeddings/KnowledgeImport.js";
import { inject, injectable } from "inversify";
import { SimilarEmbedding } from "../../../domain/models/embeddings/SimilarEmbedding.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { EmbeddingDto } from "../../dtos/index.js";
import { EmbeddingMapper } from "../../mappers/embeddings/EmbeddingMapper.js";
import { EmbeddingAppService } from "./EmbeddingAppService.js";

@injectable()
export class EmbeddingAppServiceImpl implements EmbeddingAppService {
  constructor(
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService
  ) {}

  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage> {
    return this.embeddingService.listKnowledgeImports(userId, offset, limit);
  }

  deleteKnowledgeImport(userId: string, id: string): Promise<boolean> {
    return this.embeddingService.deleteKnowledgeImport(userId, id);
  }

  async createAndStoreEmbedding(
    text: string,
    userId: string,
    model?: string,
    profile?: string,
    dimension?: number,
    abortSignal?: AbortSignal,
    sourceName?: string,
  ): Promise<EmbeddingDto[]> {
    const embeddings = await this.embeddingService.createAndStoreEmbedding(
      text, userId, model, profile, dimension, abortSignal, sourceName,
    );

    return embeddings.map(EmbeddingMapper.toDto);
  }

  async findSimilarEmbeddings(query: string, k: number = 5, userId: string, model?: string, profile?: string, dimension?: number, abortSignal?: AbortSignal, contextScope?: ContextScope): Promise<SimilarEmbedding[]> {
    return this.embeddingService.searchSimilarText(query, k, userId, { model, profile, dimension }, abortSignal, contextScope);
  }
}
