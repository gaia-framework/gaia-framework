import { imageEditSizes } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageOutputCapabilities } from '../../../../domain/models/images/ImageOutputOptions.js';

export const requestyImageConfig = 'ai.images.providers.requesty';

const gptImageCapabilities = {
  qualities: ['auto', 'low', 'medium', 'high'],
  outputFormats: ['png', 'jpeg', 'webp'],
} as const satisfies ImageOutputCapabilities;

const pngCapabilities = { outputFormats: ['png'] } as const satisfies ImageOutputCapabilities;

const singleImage = {
  capabilities: pngCapabilities,
  sizes: ['auto', '1024x1024'],
  maxInputImages: 1,
  maxOutputImages: 1,
  supportsMask: false,
} as const;

export const requestyImageRoutes = [
  {
    model: 'openai/gpt-image-2', name: 'GPT Image 2', capabilities: gptImageCapabilities,
    sizes: imageEditSizes, maxInputImages: 4, maxOutputImages: 4, supportsMask: true,
  },
  { ...singleImage, model: 'azure/openai/gpt-image-1', name: 'Azure GPT Image 1' },
  { ...singleImage, model: 'azure/openai/gpt-image-1.5', name: 'Azure GPT Image 1.5' },
  { ...singleImage, model: 'azure/openai/gpt-image-2', name: 'Azure GPT Image 2' },
  { ...singleImage, model: 'azure/mai-image-2.5', name: 'MAI Image 2.5' },
  { ...singleImage, model: 'openai/gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare' },
  { ...singleImage, model: 'openai/gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' },
] as const;
