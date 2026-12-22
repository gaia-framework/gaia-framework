import type { ImageEditBytes } from './ImageEditingProvider.js';

export interface LayerizationOptions {
  model: string;
  prompt?: string;
  editableText?: boolean;
}

export interface LayerizationResult {
  svg: string;
  /** Based on the returned layers, independent of the requested text setting. */
  hasEditableText: boolean;
}

/** An adapter that can extract layers from an arbitrary compatible saved image. */
export interface ImageLayerizationProvider {
  layerize(source: ImageEditBytes, options: LayerizationOptions, signal: AbortSignal): Promise<LayerizationResult>;
}
