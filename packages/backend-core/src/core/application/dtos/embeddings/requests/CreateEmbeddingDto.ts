export interface CreateEmbeddingDto {
  text: string;
  sourceName?: string;
  profile?: string;
  model?: string;
  dimension?: number;
}
