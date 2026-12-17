import type { ImageEditModelInfo, ImageEditSize } from '../../../models/images/ImageEditing.js';
import type { ImageOutputOptions } from '../../../models/images/ImageOutputOptions.js';

export interface ImageEditBytes { data: Buffer; mimeType: string }
export interface ImageEditingProvider {
  getModels(): ImageEditModelInfo[];
  editImages(input: ImageOutputOptions & {
    model: string;
    images: ImageEditBytes[];
    /** Validated opaque grayscale PNG aligned with the first source. White selects pixels to edit. */
    mask?: ImageEditBytes;
    prompt: string;
    numberOfImages: number;
    size: ImageEditSize;
    abortSignal: AbortSignal;
  }, userId?: string): Promise<ImageEditBytes[]>;
}

export interface ImageEditingProviderFactory {
  getModels(): ImageEditModelInfo[];
  getProvider(model: string): ImageEditingProvider;
}
