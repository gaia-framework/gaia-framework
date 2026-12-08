import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import sharp from 'sharp';
import CoreTypes from '../../../di/types.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { ImageEditingError, imageEditSizes, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditBytes, ImageEditingProvider } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import { readWithRetry, submitViduTask, viduConnection, ViduRequestError, waitForViduResult } from '../../vidu/ViduTasks.js';
import { validateImageOutputBytes } from '../ImageOutputBytes.js';

const capabilities = { sizes: imageEditSizes, outputFormats: ['png'] as const, maxOutputImages: 1 };
const editor: ImageEditModelInfo = {
  id: 'vidu/viduq2', provider: 'vidu', displayName: 'Vidu Q2',
  sizes: imageEditSizes, sizeBehavior: 'aspect_ratio', inputFormats: ['image/jpeg', 'image/png', 'image/webp'],
  supportsMask: false, maxInputImages: 7, maxOutputImages: 1, capabilities,
};

async function createImage(config: ConfigService, media: RemoteMediaFetcher, input: GenerateImageParams, references: ImageEditBytes[]) {
  const connection = viduConnection(config, 'images');
  if (!connection) throw new ImageEditingError('image_edit_unavailable', 'Vidu images are disabled.', 503);

  if ((input.model ?? editor.id) !== editor.id || !input.prompt?.trim() || input.prompt.length > 2000 ||
      (input.numberOfImages ?? 1) !== 1 || references.length > editor.maxInputImages) {
    throw new ImageEditingError('image_edit_invalid_request', 'Vidu Q2 accepts one output, up to seven references and a prompt up to 2000 characters.');
  }
  validateImageEditOptions(input, editor);

  const deadline = AbortSignal.timeout(180_000);
  const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
  signal.throwIfAborted();

  const aspectRatio = { '1024x1024': '1:1', '1536x1024': '3:2', '1024x1536': '2:3' }[input.size ?? 'auto'];
  const body = {
    model: 'viduq2', prompt: input.prompt, resolution: '1080p',
    ...(aspectRatio && { aspect_ratio: aspectRatio }),
    images: references.map(image => `data:${image.mimeType};base64,`),
  };

  const size = Buffer.byteLength(JSON.stringify(body)) +
    references.reduce((sum, image) => sum + 4 * Math.ceil(image.data.length / 3), 0);
  if (size > 20_000_000) throw new ImageEditingError('image_edit_invalid_request', 'Vidu accepts up to 20 MB of encoded input.', 413);

  for (const [index, image] of references.entries()) {
    const meta = await sharp(image.data).metadata().catch(() => undefined);
    const width = meta?.width ?? 0;
    const height = meta?.height ?? 0;
    if (!editor.inputFormats.includes(image.mimeType) || image.mimeType !== `image/${meta?.format}` ||
        (meta?.pages ?? 1) !== 1 || Math.min(width, height) < 128 || Math.max(width, height) >= 4 * Math.min(width, height)) {
      throw new ImageEditingError('image_edit_invalid_request', 'Use a PNG, JPEG or WebP still image with edges of at least 128 pixels and an aspect ratio below 4:1.');
    }

    body.images[index] += image.data.toString('base64');
  }

  const { images, ...parameters } = body;
  const payload = images.length ? body : parameters;
  const id = await submitViduTask(connection, 'reference2image', payload, signal).catch(error => {
    if (error instanceof ViduRequestError && error.status < 500) {
      throw new ImageEditingError('image_edit_provider_rejected', error.message, error.status);
    }
    throw error;
  });

  const url = await waitForViduResult(connection, id, signal);
  const { buffer } = await readWithRetry(() => media.fetch(url, {
    defaultMimeType: 'image/png', maximumBytes: 20_000_000, timeoutMs: 60_000, abortSignal: signal,
  }), signal);
  const image = await validateImageOutputBytes(buffer, 'png', () =>
    new ImageEditingError('image_edit_invalid_output', 'Vidu returned an invalid PNG.', 502));

  signal.throwIfAborted();
  return { image, url };
}

function imageError(error: unknown): ImageEditingError {
  if (error instanceof ImageEditingError) return error;
  if (error instanceof Error && error.name === 'TimeoutError') return new ImageEditingError('image_edit_timeout', 'Vidu image generation timed out.', 504);
  if (error instanceof Error && error.name === 'AbortError') return new ImageEditingError('image_edit_cancelled', 'Vidu image generation stopped.', 499);
  return new ImageEditingError('image_edit_outcome_unknown', 'Vidu image generation could not be confirmed.', 502);
}

@injectable()
export class ViduImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'vidu';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    return viduConnection(this.config, 'images') ? [{
      id: editor.id, provider: 'Vidu', providerModel: 'viduq2', displayName: editor.displayName,
      type: 'image' as const, capabilities,
    }] : [];
  }

  async generateImages(input: GenerateImageParams) {
    try {
      const { image, url } = await createImage(this.config, this.media, input, []);
      return [input.responseFormat === 'url' ? url : `data:${image.mimeType};base64,${image.data.toString('base64')}`];
    } catch (error) {
      const failure = imageError(error);
      throw new AIExecutionFailure({
        code: failure.statusCode === 499 ? 'operation_cancelled' :
          failure.statusCode < 500 ? 'provider_request_rejected' : 'provider_unavailable',
        statusCode: failure.statusCode, category: failure.code, message: failure.message, retryable: false,
      });
    }
  }
}

@injectable()
export class ViduImageEditingProvider implements ImageEditingProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    return viduConnection(this.config, 'images') ? [editor] : [];
  }

  async editImages(input: Parameters<ImageEditingProvider['editImages']>[0]) {
    if (input.mask || !input.images.length) {
      throw new ImageEditingError('image_edit_invalid_request', 'Vidu Q2 editing requires unmasked reference images.');
    }

    try {
      const { image } = await createImage(this.config, this.media, input, input.images);
      return [image];
    } catch (error) {
      throw imageError(error);
    }
  }
}
