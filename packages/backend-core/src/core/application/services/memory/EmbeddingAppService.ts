import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../../domain/models/embeddings/KnowledgeImport.js";
import { SimilarEmbedding } from "../../../domain/models/embeddings/SimilarEmbedding.js";
import { EmbeddingDto } from "../../dtos/index.js";

export interface EmbeddingAppService {
  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage>;
  deleteKnowledgeImport(userId: string, id: string): Promise<boolean>;

  createAndStoreEmbedding(
    text: string,
    userId: string,
    model?: string,
    profile?: string,
    dimension?: number,
    abortSignal?: AbortSignal,
    sourceName?: string,
  ): Promise<EmbeddingDto[]>;
  findSimilarEmbeddings(query: string, k: number, userId: string, model?: string, profile?: string, dimension?: number, abortSignal?: AbortSignal, contextScope?: ContextScope): Promise<SimilarEmbedding[]>;
}
