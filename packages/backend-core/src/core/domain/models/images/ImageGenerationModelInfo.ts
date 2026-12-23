import { BaseModelInfo } from "../models/BaseModelInfo.js";
import type { ImageOutputCapabilities } from "./ImageOutputOptions.js";

export interface ImageGenerationModelInfo extends BaseModelInfo {
  type: 'image';
  capabilities?: ImageOutputCapabilities & {
    sizes?: readonly string[];
    maxOutputImages?: number;
    supportsLayerEditor?: boolean;
    layerization?: 'design' | 'text';
    upscaleSizes?: readonly string[];
    sourceOperations?: readonly ('upscale' | 'layers' | 'cutout')[];
  };
}
