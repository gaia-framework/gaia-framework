import type { ImageEditSize, ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageGenerationModelInfo } from '../../../../domain/models/images/ImageGenerationModelInfo.js';

const standard = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const;
const square = ['auto', '1024x1024'] as const;
const exact = ['auto', '1024x1024', '1536x1024', '1024x1536', '2048x2048', '4096x4096'] as const;
const formats = ['image/png', 'image/jpeg', 'image/webp'];
export const IDEOGRAM_MAX_IMAGES = 4;
const dimensionLimit = { multiple: 32, minPixels: 65536, maxPixels: 16777216, maxEdge: 8192, maxAspectRatio: 6 };
const gptDimensionLimit = { multiple: 16, minPixels: 655360, maxPixels: 8294400, maxEdge: 3840, maxAspectRatio: 3 };

interface ImageProfile {
  displayName: string;
  sizeParam?: 'size' | 'resolution' | 'aspect_ratio' | 'preset' | 'custom' | 'ratio_colon';
  sizes?: readonly ImageEditSize[];
  customSize?: typeof dimensionLimit;
  quality?: boolean;
  background?: boolean;
  edit?: 'precise-edit' | 'remix' | 'inpaint' | 'generate';
  inputs?: number;
  mask?: 'black' | 'white';
}

export const ideogramImages = new Map<string, ImageProfile>([
  ['ideogram-4-6', { displayName: 'Ideogram 4.6', sizeParam: 'size', sizes: exact, customSize: dimensionLimit, quality: true, background: true, edit: 'precise-edit', inputs: 5, mask: 'black' }],
  ['ideogram-4-5', { displayName: 'Ideogram 4.5', sizeParam: 'size', sizes: ['auto', '1024x1024', '2048x2048'], quality: true, background: true, edit: 'precise-edit', inputs: 5, mask: 'black' }],
  ['ideogram-4', { displayName: 'Ideogram 4.0', sizeParam: 'preset', sizes: square, edit: 'remix', inputs: 1 }],
  ['ideogram-4-transparent', { displayName: 'Ideogram 4.0 Transparent', sizeParam: 'aspect_ratio', sizes: square }],
  ['ideogram-3', { displayName: 'Ideogram 3.0', sizeParam: 'preset', sizes: square, edit: 'inpaint', inputs: 1, mask: 'black' }],
  ['ideogram-3-transparent', { displayName: 'Ideogram 3.0 Transparent', sizeParam: 'aspect_ratio', sizes: square }],
  ['ideogram-2', { displayName: 'Ideogram 2.0', sizeParam: 'aspect_ratio', sizes: square, edit: 'remix', inputs: 1 }],
  ['ideogram-2a', { displayName: 'Ideogram 2a', sizeParam: 'aspect_ratio', sizes: square, edit: 'remix', inputs: 1 }],
  ['gpt-image-2-5-flare', { displayName: 'GPT Image 2.5 Flare', sizeParam: 'resolution', sizes: standard, customSize: gptDimensionLimit, quality: true, background: true, edit: 'generate', inputs: 16, mask: 'white' }],
  ['gpt-image-2-5-sunburst', { displayName: 'GPT Image 2.5 Sunburst', sizeParam: 'resolution', sizes: standard, customSize: gptDimensionLimit, quality: true, background: true, edit: 'generate', inputs: 16, mask: 'white' }],
  ['gpt-image-2', { displayName: 'GPT Image 2', sizeParam: 'resolution', sizes: standard, customSize: gptDimensionLimit, edit: 'generate', inputs: 16, mask: 'white' }],
  ['nano-banana-2', { displayName: 'Nano Banana 2', sizeParam: 'ratio_colon', sizes: standard, edit: 'generate', inputs: 10 }],
  ['nano-banana-2-1', { displayName: 'Nano Banana 2.1', sizeParam: 'ratio_colon', sizes: standard, edit: 'generate', inputs: 10 }],
  ['nano-banana-pro', { displayName: 'Nano Banana Pro', sizeParam: 'ratio_colon', sizes: standard, edit: 'generate', inputs: 10 }],
  ['p-image-ideogram', { displayName: 'P-Image Ideogram', sizeParam: 'custom', sizes: square, quality: true }],
  ['z-image', { displayName: 'Z-Image', sizeParam: 'resolution', sizes: square }],
]);

export function imageCapabilities(profile: ImageProfile): ImageGenerationModelInfo['capabilities'] {
  return {
    sizes: profile.sizes,
    customSize: profile.customSize,
    qualities: profile.quality ? ['low', 'medium', 'high'] : undefined,
    backgrounds: profile.background ? ['opaque', 'transparent'] : undefined,
    outputFormats: ['png'],
    maxOutputImages: IDEOGRAM_MAX_IMAGES,
  };
}

export function ideogramEditModel(key: string, profile: ImageProfile): ImageEditModelInfo {
  const sizes = profile.edit === 'precise-edit' || profile.edit === 'inpaint' ? ['auto'] as const : profile.sizes ?? ['auto'];
  return {
    id: 'ideogram/' + key,
    provider: 'ideogram',
    displayName: profile.displayName,
    sizes,
    sizeBehavior: profile.sizeParam === 'aspect_ratio' || profile.sizeParam === 'ratio_colon' ? 'aspect_ratio' : 'dimensions',
    inputFormats: formats,
    supportsMask: Boolean(profile.mask),
    maxInputImages: profile.inputs ?? 1,
    maxOutputImages: IDEOGRAM_MAX_IMAGES,
    capabilities: {
      ...imageCapabilities(profile),
      customSize: profile.edit === 'generate' ? profile.customSize : undefined,
      backgrounds: profile.edit === 'generate' ? imageCapabilities(profile)?.backgrounds : undefined,
    },
  };
}

export function ideogramSize(profile: ImageProfile, size?: string): Record<string, string | number> {
  if (!size || size === 'auto' || !profile.sizeParam) return {};
  if (profile.sizeParam === 'aspect_ratio' || profile.sizeParam === 'ratio_colon') {
    const ratio = { '1024x1024': '1x1', '1536x1024': '3x2', '1024x1536': '2x3' }[size];
    return ratio ? { aspect_ratio: profile.sizeParam === 'ratio_colon' ? ratio.replace('x', ':') : ratio } : {};
  }
  if (profile.sizeParam === 'custom') {
    const [width, height] = size.split('x').map(Number);
    return { custom_width: width, custom_height: height };
  }
  if (profile.sizeParam === 'preset') return { resolution: size };
  return { [profile.sizeParam]: size };
}
