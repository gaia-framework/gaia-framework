export const imageEditSizes = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const;
export const imageEditSizePattern = /^(auto|\d{1,5}x\d{1,5})$/;
export type ImageEditSize = typeof imageEditSizes[number] | `${number}x${number}`;
import type { ImageOutputOptions, ImageOutputCapabilities } from './ImageOutputOptions.js';

export interface ImageEditSelection {
  readonly model: string;
  readonly maskMediaId: string;
  readonly maskSourceMediaId: string;
}

export interface ImageEditRequest extends ImageOutputOptions {
  inputMediaIds: string[];
  maskMediaId?: string;
  maskSourceMediaId?: string;
  prompt: string;
  model?: string;
  numberOfImages?: number;
  size?: ImageEditSize;
}

export interface ImageEditModelInfo {
  id: string;
  provider: string;
  displayName: string;
  sizes: readonly ImageEditSize[];
  sizeBehavior: 'dimensions' | 'aspect_ratio';
  inputFormats: readonly string[];
  maxInputImages: number;
  maxOutputImages: number;
  supportsMask?: boolean;
  capabilities?: ImageOutputCapabilities;
}

export interface ImageEditResult {
  operationId: string;
  layerDocumentId?: string;
  hasEditableText?: boolean;
  model: string;
  images: Array<{ type: 'image'; mediaId: string }>;
}

export interface ImageEditLimits {
  maxInputImages: number;
  maxOutputImages: number;
  maxInputBytes: number;
  maxTotalInputBytes: number;
  maxInputPixels: number;
  timeoutMs: number;
  concurrency: number;
}

export const defaultImageEditLimits: Readonly<ImageEditLimits> = {
  maxInputImages: 4, maxOutputImages: 4, maxInputBytes: 10 * 1024 * 1024,
  maxTotalInputBytes: 25 * 1024 * 1024, maxInputPixels: 16_822_272,
  timeoutMs: 180_000, concurrency: 2,
};

export class ImageEditingError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode = 422) {
    super(message);
    this.name = 'ImageEditingError';
  }
}
