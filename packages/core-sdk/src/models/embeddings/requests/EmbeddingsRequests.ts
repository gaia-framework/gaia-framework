export interface CreateEmbeddingParams {
  text: string;
  sourceName?: string;
  profile?: string;
  model?: string;
  dimension?: number;
}

export interface SearchEmbeddingsParams {
  query: string;
  k?: number;
  profile?: string;
  model?: string;
  dimension?: number;
}
