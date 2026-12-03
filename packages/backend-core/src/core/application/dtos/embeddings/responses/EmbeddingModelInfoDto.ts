import { BaseModelInfoDto } from "../../models/BaseModelInfoDto.js";

export interface EmbeddingModelInfoDto extends BaseModelInfoDto {
  /** @deprecated Use providerModel. */
  name?: string;
  dimension?: number;
  defaultDimension?: number;
  supportedDimensions?: readonly number[];
  modalities?: readonly ("text" | "image" | "multimodal")[];
  supportedPurposes?: readonly ("document" | "query")[];
  type: 'embedding';
}
