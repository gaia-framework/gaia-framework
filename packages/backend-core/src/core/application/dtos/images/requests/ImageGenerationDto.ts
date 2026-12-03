import type { ImageOutputOptions } from '../../../../domain/models/images/ImageOutputOptions.js';
export interface ImageGenerationDto extends ImageOutputOptions {
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: string;
}
