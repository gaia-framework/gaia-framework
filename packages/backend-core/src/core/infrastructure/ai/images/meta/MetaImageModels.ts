import type { ConfigService } from '@gaia-framework/config';
import { imageEditSizes, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import { META_BASE_URL } from '../../llm/providers/meta/MetaConfig.js';

export const metaImageConfig = 'ai.images.providers.meta';

export function metaImageBaseUrl(config: ConfigService): string {
  return config.getOptionalString(metaImageConfig + '.apiUrl')?.trim() || META_BASE_URL;
}

export const museImage1 = {
  id: 'meta/muse-image-1.0',
  providerModel: 'muse-image-1.0',
  displayName: 'Muse Image 1.0',
  provider: 'Meta',
  type: 'image',
  capabilities: {
    sizes: [...imageEditSizes, '1792x1024', '1024x1792'],
    maxOutputImages: 10,
    outputFormats: ['png'],
  },
} as const;

export const museImage2 = {
  id: 'meta/muse-image-2.0',
  providerModel: 'muse-image-2.0',
  displayName: 'Muse Image 2',
  provider: 'Meta',
  type: 'image',
  capabilities: {
    sizes: [...imageEditSizes, '1280x720', '720x1280', '1920x1080', '1080x1920', '2048x2048'],
    maxOutputImages: 10,
    outputFormats: ['png', 'jpeg', 'webp'],
    referenceTagPrefix: '@Image',
    customSize: {
      multiple: 1,
      pixelRounding: 16,
      maxEdge: 4288,
      minPixels: 262_144,
      maxPixels: 4_608_000,
      maxAspectRatio: 4,
    },
  },
} as const;

const inputFormats = ['image/png', 'image/jpeg', 'image/webp'];

export const metaImageEditors: ImageEditModelInfo[] = [
  {
    id: museImage1.id,
    displayName: museImage1.displayName,
    provider: 'meta',
    inputFormats,
    sizes: imageEditSizes,
    sizeBehavior: 'aspect_ratio',
    maxInputImages: 4,
    maxOutputImages: 4,
    capabilities: { outputFormats: museImage1.capabilities.outputFormats },
  },
  {
    id: museImage2.id,
    displayName: museImage2.displayName,
    provider: 'meta',
    inputFormats,
    sizes: museImage2.capabilities.sizes,
    sizeBehavior: 'dimensions',
    maxInputImages: 10,
    maxOutputImages: museImage2.capabilities.maxOutputImages,
    capabilities: {
      outputFormats: museImage2.capabilities.outputFormats,
      customSize: museImage2.capabilities.customSize,
      referenceTagPrefix: museImage2.capabilities.referenceTagPrefix,
    },
  },
];
