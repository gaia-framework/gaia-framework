import type { ImageOutputOptions } from '../ImageOutputOptions';
export interface GenerateImageParams extends ImageOutputOptions {
  operation?: 'upscale' | 'layers' | 'cutout';
  sourceMediaId?: string;
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: string;
  signal?: AbortSignal;
}
