export interface SimilarEmbedding {
  text: string;
  score: number;
  embedding: number[];
  chunkIndex?: number;
  chunkGroupId?: string;
}