export interface Embedding {
  id: string;
  text: string;
  chunkIndex?: number;
  chunkGroupId?: string;
  embedding: number[];
  createdAt: Date;
  updatedAt: Date;
  userId?: string;
  model?: string;
  dimension?: number;
  embeddingSpaceKey?: string;
  projectionGenerationId?: string;
}

export interface SimilarEmbedding {
  text: string;
  score: number;
  embedding: number[];
  chunkIndex?: number;
  chunkGroupId?: string;
}
