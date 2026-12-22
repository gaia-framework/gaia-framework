import { ImageGenerationModelInfo } from "../../../models/images/ImageGenerationModelInfo.js";
import type { ImageOutputOptions } from "../../../models/images/ImageOutputOptions.js";

/**
 * Parameters for generating images using an image generation provider.
 */
export interface ImageGenerationWorkflow {
  operation?: 'upscale' | 'layers' | 'cutout';
  sourceMediaId?: string;
}

export interface GenerateImageParams extends ImageOutputOptions, ImageGenerationWorkflow {
  abortSignal?: AbortSignal;
  /**
   * The prompt or description to generate the image(s) from.
   */
  prompt: string;

  /**
   * The model identifier to use for image generation.
   * If not specified, the provider's default model may be used.
   */
  model?: string;

  /**
   * The number of images to generate.
   * If not specified, the provider's default number may be used.
   */
  numberOfImages?: number;

  /**
   * The desired size of the generated image(s), e.g., "1024x1024".
   * If not specified, the provider's default size may be used.
   */
  size?: string;

  /**
   * The format of the response, either as a URL or a base64-encoded string.
   * Not all providers may support all formats.
   */
  responseFormat?: 'url' | 'base64';
}

/**
 * Interface for image generation providers.
 *
 * Implementations of this interface are responsible for generating images
 * using one or more supported models, and for providing metadata about available models.
 */
export interface ImageGenerationProvider {
  /**
   * Unique identifier for the image generation provider.
   */
  id: string;

  /** Optional extraction for images regardless of their original generator. */
  layerize?: import('./ImageLayerizationProvider.js').ImageLayerizationProvider['layerize'];

  /** Original provider workflow, including Nano Banana 3. */
  createLayerDocument?(source: import('./ImageEditingProvider.js').ImageEditBytes, signal: AbortSignal): Promise<string>;

  /**
   * Generates images based on the provided parameters.
   *
   * @param params - The parameters for image generation.
   * @returns A promise that resolves to an array of image results (URLs or base64 strings).
   */
  generateFromSource?(
    params: GenerateImageParams,
    source: import('./ImageEditingProvider.js').ImageEditBytes,
  ): Promise<string[]>;

  /** Pass the authenticated owner separately from model-supplied fields. Never send the raw ID upstream. */
  generateImages(params: GenerateImageParams, userId?: string): Promise<string[]>;

  /**
   * Returns metadata for all available image generation models supported by this provider.
   *
   * @returns An array of ImageGenerationModelInfo objects describing each model.
   */
  getModels(): ImageGenerationModelInfo[];
}
