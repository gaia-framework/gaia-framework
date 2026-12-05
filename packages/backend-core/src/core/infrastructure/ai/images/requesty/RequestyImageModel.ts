import type { ImageOutputCapabilities } from '../../../../domain/models/images/ImageOutputOptions.js';

export const requestyImage = {
  id: 'requesty/openai/gpt-image-2',
  providerModel: 'openai/gpt-image-2',
  displayName: 'GPT Image 2 (Requesty)',
  config: 'ai.images.providers.requesty',
} as const;

export const requestyImageCapabilities = {
  qualities: ['auto', 'low', 'medium', 'high'],
  outputFormats: ['png', 'jpeg', 'webp'],
} as const satisfies ImageOutputCapabilities;
