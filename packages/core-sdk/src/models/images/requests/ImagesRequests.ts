import type { ImageOutputOptions } from '../ImageOutputOptions';
export interface GenerateImageParams extends ImageOutputOptions {
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: string;
  signal?: AbortSignal;
}
