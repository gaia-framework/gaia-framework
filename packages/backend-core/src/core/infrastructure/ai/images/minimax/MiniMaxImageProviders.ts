import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import sharp from 'sharp';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import {
  ImageEditingError,
  imageEditSizes,
  type ImageEditModelInfo,
} from '../../../../domain/models/images/ImageEditing.js';
import type {
  GenerateImageParams,
  ImageGenerationProvider,
} from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type {
  ImageEditBytes,
  ImageEditingProvider,
} from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import {
  miniMaxConnection,
  miniMaxImageMimeTypes,
  miniMaxJson,
  miniMaxReferenceData,
  MiniMaxResponseError,
} from '../../minimax/MiniMaxVisualApi.js';
import { validateImageOutputBytes } from '../ImageOutputBytes.js';

const imageModels = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'] as const;
const capabilities = {
  outputFormats: ['png', 'jpeg', 'webp'] as const,
  outputCompression: true,
  sizes: imageEditSizes,
  maxOutputImages: 10,
  customSize: {
    multiple: 1,
    maxEdge: 7746,
    minPixels: 655_360,
    maxPixels: 20_000_000,
    maxAspectRatio: 3,
  },
};

const editors: ImageEditModelInfo[] = imageModels.map(model => ({
  id: `minimax/${model}`,
  provider: 'minimax',
  displayName: model,
  sizes: imageEditSizes,
  sizeBehavior: 'dimensions',
  inputFormats: miniMaxImageMimeTypes,
  supportsMask: false,
  maxInputImages: 16,
  maxOutputImages: capabilities.maxOutputImages,
  capabilities,
}));

const imageResult = z.object({
  data: z.array(z.object({ url: z.url({ protocol: /^https$/ }), error: z.null().optional() })),
});

const invalidOutput = () =>
  new ImageEditingError(
    'image_edit_invalid_output',
    'MiniMax returned an incomplete or invalid image result.',
    502,
  );

type EditInput = Parameters<ImageEditingProvider['editImages']>[0];

async function downloadImages(
  media: RemoteMediaFetcher,
  urls: string[],
  format: NonNullable<GenerateImageParams['outputFormat']>,
  size: string | undefined,
  signal: AbortSignal,
): Promise<ImageEditBytes[]> {
  const images: ImageEditBytes[] = [];
  let remainingBytes = 64 * 1024 ** 2;

  for (const url of urls) {
    if (remainingBytes <= 0) throw invalidOutput();

    const { buffer } = await media.fetch(url, {
      defaultMimeType: `image/${format}`,
      maximumBytes: Math.min(remainingBytes, 20_000_000),
      timeoutMs: 60_000,
      abortSignal: signal,
    });
    const image = await validateImageOutputBytes(
      buffer,
      format,
      invalidOutput,
      capabilities.customSize.maxPixels,
    );

    if (size && size !== 'auto') {
      const { width, height } = await sharp(buffer).metadata();
      const [requestedWidth, requestedHeight] = size.split('x').map(Number);
      if (width !== requestedWidth || height !== requestedHeight) throw invalidOutput();
    }

    images.push(image);
    remainingBytes -= buffer.byteLength;
    signal.throwIfAborted();
  }

  return images;
}

async function imageResults(
  config: ConfigService,
  media: RemoteMediaFetcher,
  input: GenerateImageParams,
  references?: string[],
) {
  const connection = miniMaxConnection(config, 'images');
  if (!connection) {
    throw new ImageEditingError(
      'image_edit_unavailable',
      'MiniMax image generation is disabled.',
      503,
    );
  }

  const model = (input.model ?? editors[0].id).slice('minimax/'.length);
  const n = input.numberOfImages ?? 1;

  if (
    !Number.isInteger(n) ||
    n < 1 ||
    n > capabilities.maxOutputImages ||
    !input.prompt?.trim() ||
    input.prompt.length > 32_000
  ) {
    throw new ImageEditingError(
      'image_edit_invalid_request',
      'MiniMax requires a prompt up to 32,000 characters and 1 to 10 output images.',
    );
  }

  const format = input.outputFormat ?? 'png';
  const deadline = AbortSignal.timeout(600_000);
  const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline;
  const raw = await miniMaxJson(
    connection,
    references ? 'v1/images/edits' : 'v1/images/generations',
    signal,
    {
      model,
      prompt: input.prompt,
      size: input.size ?? 'auto',
      n,
      output_format: format,
      output_compression: input.outputCompression,
      response_format: 'url',
      images: references?.map(image_url => ({ image_url })),
    },
  );

  const result = imageResult.safeParse(raw);
  if (!result.success || result.data.data.length !== n) throw invalidOutput();

  const urls = result.data.data.map(image => image.url);
  const images = await downloadImages(media, urls, format, input.size, signal);
  return { urls, images };
}

function imageError(error: unknown, signal?: AbortSignal): ImageEditingError {
  if (error instanceof ImageEditingError) return error;
  if (
    signal?.reason?.name === 'TimeoutError' ||
    (error instanceof Error && error.name === 'TimeoutError')
  ) {
    return new ImageEditingError('image_edit_timeout', 'MiniMax image generation timed out.', 504);
  }
  if (signal?.aborted) {
    return new ImageEditingError(
      'image_edit_cancelled',
      'MiniMax image generation was cancelled.',
      499,
    );
  }

  if (error instanceof MiniMaxResponseError && error.status < 500) {
    return new ImageEditingError('image_edit_provider_rejected', error.message, error.status);
  }
  return new ImageEditingError(
    'image_edit_outcome_unknown',
    'MiniMax image generation could not be confirmed.',
    502,
  );
}

function generationFailureCode(status: number): AIExecutionFailure['code'] {
  switch (status) {
    case 401:
      return 'provider_authentication_failed';
    case 403:
      return 'provider_access_denied';
    case 429:
      return 'provider_rate_limited';
    case 499:
      return 'operation_cancelled';
    case 504:
      return 'provider_timeout';
    default:
      return status < 500 ? 'provider_request_rejected' : 'provider_unavailable';
  }
}

@injectable()
export class MiniMaxImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'minimax';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!miniMaxConnection(this.config, 'images')) return [];

    return imageModels.map(model => ({
      id: `minimax/${model}`,
      providerModel: model,
      provider: 'MiniMax',
      displayName: model,
      type: 'image' as const,
      capabilities,
    }));
  }

  async generateImages(input: GenerateImageParams): Promise<string[]> {
    const id = input.model ?? editors[0].id;

    try {
      if (!editors.some(editor => editor.id === id)) {
        throw new ImageEditingError(
          'image_edit_invalid_request',
          'Unsupported MiniMax image model.',
        );
      }
      validateImageEditOptions(input, editors[0]);

      const { images, urls } = await imageResults(this.config, this.media, input);
      if (input.responseFormat === 'url') return urls;

      return images.map(image => `data:${image.mimeType};base64,${image.data.toString('base64')}`);
    } catch (error) {
      const failure = imageError(error, input.abortSignal);
      throw new AIExecutionFailure({
        code: generationFailureCode(failure.statusCode),
        category: failure.code,
        statusCode: failure.statusCode,
        retryable: false,
        message: failure.message,
      });
    }
  }
}

@injectable()
export class MiniMaxImageEditingProvider implements ImageEditingProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels(): ImageEditModelInfo[] {
    return miniMaxConnection(this.config, 'images') ? editors : [];
  }

  async editImages(input: EditInput): Promise<ImageEditBytes[]> {
    input.abortSignal.throwIfAborted();
    const editor = editors.find(candidate => candidate.id === input.model);
    if (
      !editor ||
      input.mask ||
      !input.images.length ||
      input.images.length > editor.maxInputImages
    ) {
      throw new ImageEditingError(
        'image_edit_invalid_request',
        'MiniMax accepts one to sixteen unmasked reference images.',
      );
    }
    validateImageEditOptions(input, editor);

    // Keep the complete inline JSON request (including Base64 expansion) below the provider's 64 MiB limit.
    if (input.images.reduce((bytes, image) => bytes + image.data.byteLength, 0) > 47 * 1024 ** 2) {
      throw new ImageEditingError(
        'image_edit_invalid_request',
        'MiniMax image references exceed the upload limit.',
        413,
      );
    }

    let references: string[];
    try {
      references = await Promise.all(
        input.images.map(image =>
          miniMaxReferenceData(image.data, image.mimeType, {
            minEdge: 128,
            maxEdge: 8192,
            maxAspectRatio: 4,
          }),
        ),
      );
    } catch {
      throw new ImageEditingError(
        'image_edit_invalid_request',
        'Use PNG, JPEG or WebP images with 128–8192 px edges and an aspect ratio up to 4:1.',
      );
    }

    try {
      const { images } = await imageResults(this.config, this.media, input, references);
      return images;
    } catch (error) {
      throw imageError(error, input.abortSignal);
    }
  }
}
