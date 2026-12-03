import { BaseModelInfo } from "../models/BaseModelInfo.js";
import type { ImageOutputCapabilities } from "./ImageOutputOptions.js";

export interface ImageGenerationModelInfo extends BaseModelInfo { 
  type: 'image';
  capabilities?: ImageOutputCapabilities & { sizes?: readonly string[]; maxOutputImages?: number };
}
