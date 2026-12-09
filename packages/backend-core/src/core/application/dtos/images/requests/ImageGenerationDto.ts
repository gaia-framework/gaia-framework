import type { ImageOutputOptions } from '../../../../domain/models/images/ImageOutputOptions.js';
export interface ImageGenerationDto extends ImageOutputOptions {
  operation?: 'upscale' | 'layers' | 'cutout';
  sourceMediaId?: string;
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: string;
}
