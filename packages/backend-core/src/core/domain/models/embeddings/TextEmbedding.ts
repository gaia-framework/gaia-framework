export interface TextEmbedding {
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

export interface TextEmbeddingChunk {
  text: string;
  embedding: number[];
  chunkIndex: number;
  model?: string;
  dimension?: number;
  embeddingSpaceKey?: string;
}
