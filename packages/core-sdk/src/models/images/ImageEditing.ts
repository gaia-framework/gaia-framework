import type { ImageOutputOptions, ImageOutputCapabilities } from './ImageOutputOptions';
export type ImageEditSize = 'auto' | `${number}x${number}`;
export interface EditImageParams extends ImageOutputOptions {
  inputMediaIds: string[];
  /** Persisted painted selection for the first image in inputMediaIds. */
  maskMediaId?: string;
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: ImageEditSize;
}
export interface EditImageResponse {
  operationId: string;
  model: string;
  images: Array<{ type: 'image'; mediaId: string }>;
}
export interface ImageEditingCapabilities {
  enabled: boolean;
  defaultModel: string;
  models: Array<{ id: string; provider: string; displayName: string; sizes: ImageEditSize[];
    sizeBehavior: 'dimensions' | 'aspect_ratio'; inputFormats: string[]; maxInputImages: number; maxOutputImages: number;
    supportsMask?: boolean; capabilities?: ImageOutputCapabilities }>;
  limits: { maxInputImages: number; maxOutputImages: number; maxInputBytes: number; maxTotalInputBytes: number;
    maxInputPixels: number; timeoutMs: number; concurrency: number };
}
