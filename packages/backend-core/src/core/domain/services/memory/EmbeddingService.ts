import type { ContextScope } from '../../models/projects/ContextScope.js';
import type { KnowledgeImportPage } from "../../models/embeddings/KnowledgeImport.js";
import { EmbeddingModelInfo } from "../../models/embeddings/EmbeddingModelInfo.js";
import { SimilarEmbedding } from "../../models/embeddings/SimilarEmbedding.js";
import { TextEmbeddingChunk, TextEmbedding } from "../../models/embeddings/TextEmbedding.js";
import { EmbeddingInputPurpose, EmbeddingProfileSelector, EmbeddingResult, EmbeddingSpaceDefinition } from "../../models/embeddings/EmbeddingProfile.js";

export interface EmbeddingService {
  listKnowledgeImports(userId: string, offset: number, limit: number): Promise<KnowledgeImportPage>;
  deleteKnowledgeImport(userId: string, id: string): Promise<boolean>;

  resolveSpace(selector?: EmbeddingProfileSelector): Promise<EmbeddingSpaceDefinition>;
  embedText(
    text: string,
    purpose: EmbeddingInputPurpose,
    selector?: EmbeddingProfileSelector,
    abortSignal?: AbortSignal,
  ): Promise<readonly EmbeddingResult[]>;
  embedInSpace(
    text: string,
    purpose: EmbeddingInputPurpose,
    space: EmbeddingSpaceDefinition,
    abortSignal?: AbortSignal,
  ): Promise<readonly EmbeddingResult[]>;
  createEmbedding(text: string, model?: string, abortSignal?: AbortSignal): Promise<TextEmbeddingChunk[]>;
  createAndStoreEmbedding(
    text: string,
    userId: string,
    model?: string,
    profile?: string,
    dimension?: number,
    abortSignal?: AbortSignal,
    sourceName?: string,
  ): Promise<TextEmbedding[]>;
  searchSimilarText(
    query: string,
    k: number,
    userId: string,
    selector?: EmbeddingProfileSelector,
    abortSignal?: AbortSignal,
    contextScope?: ContextScope,
  ): Promise<SimilarEmbedding[]>;
  findSimilarEmbeddings(embedding: number[], k: number, userId: string, contextScope?: ContextScope): Promise<SimilarEmbedding[]>;
  getModels(): Promise<EmbeddingModelInfo[]>;
}
