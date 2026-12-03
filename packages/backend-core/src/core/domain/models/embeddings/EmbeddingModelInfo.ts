import { BaseModelInfo } from "../models/BaseModelInfo.js";

export interface EmbeddingModelInfo extends BaseModelInfo {
  defaultDimension?: number;
  supportedDimensions?: readonly number[];
  modalities?: readonly ("text" | "image" | "multimodal")[];
  supportedPurposes?: readonly ("document" | "query")[];
  /** @deprecated Use defaultDimension. */
  dimension?: number;
  type: 'embedding';
}

export interface EmbeddingModelsResponse {
  models: EmbeddingModelInfo[];
}

export interface EmbeddingModelConfig {
  name: string;
  defaultDimension: number;
  supportedDimensions: readonly number[];
  modalities: readonly ("text" | "image" | "multimodal")[];
}
