export interface FindSimilarEmbeddingsDto {
  query: string;
  k: number;
  profile?: string;
  model?: string;
  dimension?: number;
}
