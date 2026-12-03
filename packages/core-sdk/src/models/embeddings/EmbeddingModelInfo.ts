export interface EmbeddingModelInfo {
  id: string;
  providerModel: string;
  /** @deprecated Use providerModel. */
  name: string;
  displayName: string;
  dimension?: number;
  defaultDimension?: number;
  supportedDimensions?: readonly number[];
  modalities?: readonly ("text" | "image" | "multimodal")[];
  supportedPurposes?: readonly ("document" | "query")[];
  provider: string;
}
