import sharp from 'sharp';
import { classifyAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { ImageEditingError } from '../../../../domain/models/images/ImageEditing.js';
import type { GoogleGenAI } from '@google/genai';
import { validateImageOutputOptions, validateImageSize } from '../../../../domain/models/images/ImageOutputOptions.js';
import type { ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { GenerateImageParams } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';

const squareTiers: Readonly<Record<string, string>> = {
  '1024x1024': '1K',
  '2048x2048': '2K',
  '4096x4096': '4K',
  '8192x8192': '8K',
};

export const nanoBanana3Capabilities = {
  sourceOperations: ['upscale', 'layers', 'cutout'],
  sizes: ['auto', ...Object.keys(squareTiers), '1536x1024', '1024x1536'],
  customSize: { multiple: 16, maxEdge: 5792, minPixels: 512 ** 2, maxPixels: 2048 ** 2, maxAspectRatio: 8 },
  outputFormats: ['png', 'jpeg'],
  backgrounds: ['opaque', 'transparent'],
  maxOutputImages: 4,
} as const;

type ImagePart = {
  type: 'image';
  mime_type: string;
  data: string;
  annotations?: { type: 'image_metadata'; reference_type: 'base_image' | 'mask' }[];
};

export function nanoBanana3Input(image: ImageEditBytes, role?: 'base_image' | 'mask'): ImagePart {
  return {
    type: 'image', mime_type: image.mimeType, data: image.data.toString('base64'),
    ...(role && { annotations: [{ type: 'image_metadata', reference_type: role }] }),
  };
}

export async function requestNanoBanana3Image(
  ai: GoogleGenAI,
  params: GenerateImageParams,
  references: ImagePart[] = [],
): Promise<{ data: string; mimeType: string }> {
  const size = params.size ?? 'auto';
  validateImageSize(size, nanoBanana3Capabilities.sizes, nanoBanana3Capabilities.customSize);
  validateImageOutputOptions(params, nanoBanana3Capabilities);
  params.abortSignal?.throwIfAborted();

  const tier = squareTiers[size];
  const mimeType = params.outputFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
  const responseFormat = {
    type: 'image' as const, mime_type: mimeType,
    ...(tier && { image_size: tier, aspect_ratio: '1:1' }),
    ...(params.background && { background: params.background }),
  };
  const interaction = await ai.interactions.create({
    model: 'gemini-nano-banana-3',
    store: false,
    input: [...references, { type: 'text', text: params.prompt }],
    response_format: responseFormat,
    ...(!tier && size !== 'auto' && { generation_config: { image_config: { image_size: size } } }),
  }, { signal: params.abortSignal, timeout: 300_000, maxRetries: 0 }).catch(error => { throw classifyAIExecutionFailure(error); });

  const image = interaction.output_image;
  if (interaction.status !== 'completed' || !image?.data || image.mime_type !== mimeType) {
    throw new Error('Nano Banana 3 did not return a completed image in the requested format.');
  }
  return { data: image.data, mimeType };
}

export async function requestNanoBanana3Source(
  ai: GoogleGenAI,
  params: GenerateImageParams,
  source: ImageEditBytes,
): Promise<string[]> {
  params.abortSignal?.throwIfAborted();
  const reference = nanoBanana3Input(source);
  const options = { signal: params.abortSignal, timeout: 300_000, maxRetries: 0 };
  if (params.operation === 'cutout') {
    if (params.size && params.size !== 'auto') {
      throw new ImageEditingError('image_operation_size', 'Use automatic sizing to isolate a subject.');
    }
    const image = await requestNanoBanana3Image(ai, {
      ...params,
      prompt: 'Isolate the requested subject from this image on a transparent background. Preserve its appearance. '
        + (params.prompt.trim() || 'Keep the main subject.'),
      outputFormat: 'png',
      background: 'transparent',
    }, [reference]);
    const png = sharp(Buffer.from(image.data, 'base64'));
    const { channels, isOpaque } = await png.stats();
    const alpha = channels.at(-1);
    if (!alpha || isOpaque || alpha.max === 0) {
      throw new Error('Nano Banana 3 did not return a transparent cutout.');
    }
    return ['data:image/png;base64,' + image.data];
  }

  if (params.operation === 'upscale') {
    const tier = squareTiers[params.size ?? '2048x2048'];
    if (!tier || tier === '1K') throw new ImageEditingError('image_operation_size', 'Choose a 2K, 4K or 8K upscale target.');
    const { autoOrient: { width, height } } = await sharp(source.data).metadata();
    if (Math.min(width, height) < 16 || Math.max(width, height) > 16384 ||
        Math.max(width, height) > Math.min(width, height) * 8) {
      throw new ImageEditingError('image_operation_size', 'The source is outside the Nano Banana 3 upscale dimensions.');
    }
    if (tier === '8K' && Math.max(width, height) < 4096 && Math.ceil(width / 32) * Math.ceil(height / 32) <= 2048) {
      throw new ImageEditingError('image_operation_size', 'Upscale this image to 2K before selecting an 8K target.');
    }

    // The API accepts task on image_config. The installed SDK currently types only its sizing fields.
    const imageConfig: { task: 'upscale'; image_size?: string } = { task: 'upscale' };
    const interaction = await ai.interactions.create({
      model: 'gemini-nano-banana-3',
      store: false,
      input: [reference],
      generation_config: { image_config: imageConfig },
      response_format: { type: 'image', mime_type: 'image/png', image_size: tier },
    }, options).catch(error => { throw classifyAIExecutionFailure(error); });
    const image = interaction.output_image;
    if (interaction.status !== 'completed' || !image?.data || image.mime_type !== 'image/png') {
      throw new Error('Nano Banana 3 did not return the upscaled PNG.');
    }
    return ['data:image/png;base64,' + image.data];
  }

  if (params.operation !== 'layers' || (params.size && params.size !== 'auto')) {
    throw new ImageEditingError('image_operation_size', 'Choose automatic sizing for layer decomposition.');
  }
  const interaction = await ai.interactions.create({
    model: 'gemini-nano-banana-3',
    store: false,
    input: [reference, { type: 'text', text: [
      'Decompose this image into three separate registered full-canvas PNG layers. First the inpainted opaque background,',
      'then two transparent foreground layers. Keep the original positions and scale. ' + params.prompt,
    ].join(' ') }],
    generation_config: { thinking_level: 'high' },
    response_format: { type: 'image', mime_type: 'image/png', image_size: '2K' },
  }, options).catch(error => { throw classifyAIExecutionFailure(error); });
  const layers = interaction.steps.flatMap(step => step.type === 'model_output'
    ? (step.content ?? []).flatMap(part => part.type === 'image' && part.mime_type === 'image/png' && part.data
      ? ['data:image/png;base64,' + part.data] : []) : []);
  if (interaction.status !== 'completed' || layers.length < 3 || layers.length > 6) {
    throw new Error('Nano Banana 3 did not return a complete set of raster layers.');
  }
  return layers;
}
