import type { BaseModelInfo } from '../catalog';
import type { ImageOutputCapabilities } from './ImageOutputOptions';

export interface ImageGenerationModelInfo extends BaseModelInfo {
  type: 'image';
  capabilities?: ImageOutputCapabilities & { sizes?: readonly string[]; maxOutputImages?: number };
}
