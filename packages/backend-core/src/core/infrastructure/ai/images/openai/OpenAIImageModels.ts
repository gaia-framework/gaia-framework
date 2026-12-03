import type { ImageOutputCapabilities, ImageOutputOptions } from '../../../../domain/models/images/ImageOutputOptions.js';
import { imageBackgrounds, imageOutputFormats, imageQualities, validateImageOutputOptions, validateImageSize, ImageOutputValidationError } from '../../../../domain/models/images/ImageOutputOptions.js';

export const openAIImageModels = ['dall-e-3', 'dall-e-2', 'gpt-image-1', 'gpt-image-1.5', 'gpt-image-2',
  'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] as const;
export const openAIEditModels = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst',
  'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'] as const;
export const gptImageSizes = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const;
const staticImageOutputFormats = imageOutputFormats.filter(format => format !== 'gif');
const animationCapabilities = {
  minFrameCount: 2, maxFrameCount: 16, minFrameDurationMs: 20, maxFrameDurationMs: 2000,
} as const;

export function openAIImageCapabilities(model: string): ImageOutputCapabilities {
  if (!model.startsWith('gpt-image-')) {
    return {};
  }

  const supportsAnimation = model.startsWith('gpt-image-2.6-');
  const supportsExtendedQuality = /^gpt-image-2\.[56]-/.test(model);
  const capabilities: ImageOutputCapabilities = {
    qualities: supportsExtendedQuality ? imageQualities : ['auto', 'low', 'medium', 'high'],
    backgrounds: imageBackgrounds,
    outputFormats: supportsAnimation ? imageOutputFormats : staticImageOutputFormats,
    outputCompression: true,
  };

  if (supportsAnimation) {
    capabilities.animation = animationCapabilities;
  }

  if (model.startsWith('gpt-image-2')) {
    capabilities.customSize = {
      multiple: 16,
      maxEdge: 3840,
      minPixels: 655_360,
      maxPixels: 8_294_400,
      maxAspectRatio: 3,
    };
  }

  return capabilities;
}
export function openAIImageSizes(model: string): readonly string[] {
  if (model === 'dall-e-2') return ['256x256', '512x512', '1024x1024'];
  if (model === 'dall-e-3') return ['1024x1024', '1792x1024', '1024x1792'];
  return gptImageSizes;
}
export function validateOpenAIImageRequest(model: string, input: ImageOutputOptions & { size?: string; numberOfImages?: number; prompt: string }): void {
  const capabilities = openAIImageCapabilities(model);
  validateImageOutputOptions(input, capabilities);
  validateImageSize(input.size ?? (model.startsWith('gpt-image-') ? 'auto' : '1024x1024'),
    openAIImageSizes(model), input.outputFormat === 'gif' ? undefined : capabilities.customSize);
  const count = input.numberOfImages ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > (model === 'dall-e-3' ? 1 : 10)) throw new ImageOutputValidationError('Unsupported image count.');
  if (typeof input.prompt !== 'string' || !input.prompt.trim()
    || input.prompt.length > (model === 'dall-e-2' ? 1000 : model === 'dall-e-3' ? 4000 : 32_000)) {
    throw new ImageOutputValidationError('Provide a non-empty prompt within the selected image model limits.');
  }
}
export function openAIImageOutputParams(input: ImageOutputOptions) {
  return {
    ...(input.quality !== undefined ? { quality: input.quality } : {}),
    ...(input.background !== undefined ? { background: input.background } : {}),
    output_format: input.outputFormat ?? 'png',
    ...(input.outputCompression !== undefined ? { output_compression: input.outputCompression } : {}),
    ...(input.frameCount !== undefined ? { frame_count: input.frameCount } : {}),
    ...(input.frameDurationMs !== undefined ? { frame_duration_ms: input.frameDurationMs } : {}),
  };
}
