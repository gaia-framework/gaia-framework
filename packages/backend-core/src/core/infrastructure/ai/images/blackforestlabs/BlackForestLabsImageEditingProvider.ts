import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import { inject, injectable } from 'inversify';
import { ImageEditingError, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditingProvider, ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import CoreTypes from '../../../di/types.js';
import { validateImageOutputBytes } from '../ImageOutputBytes.js';
import { BlackForestLabsRequestError, flux31, flux31Capabilities, requestBflImage } from './BlackForestLabsImageClient.js';

const configPath = 'ai.images.providers.blackforestlabs';
const model: ImageEditModelInfo = {
  id: `bfl/${flux31}`, displayName: 'FLUX 3.1 Image', provider: 'bfl',
  sizes: flux31Capabilities.sizes, sizeBehavior: 'dimensions', supportsMask: true,
  inputFormats: ['image/jpeg', 'image/png', 'image/webp'], maxInputImages: 4, maxOutputImages: 1,
  capabilities: { outputFormats: flux31Capabilities.outputFormats, customSize: flux31Capabilities.customSize },
};

@injectable()
export class BlackForestLabsImageEditingProvider implements ImageEditingProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly mediaFetcher: RemoteMediaFetcher,
  ) {}

  private get apiKey(): string | undefined {
    if (!this.config.getOptionalBoolean(`${configPath}.enabled`)) return undefined;
    return this.config.getOptionalString(`${configPath}.apiKey`)?.trim();
  }

  getModels(): ImageEditModelInfo[] {
    return this.apiKey ? [model] : [];
  }

  async editImages(input: Parameters<ImageEditingProvider['editImages']>[0]): Promise<ImageEditBytes[]> {
    const apiKey = this.apiKey;
    if (!apiKey || input.model !== model.id) {
      throw new ImageEditingError('image_edit_unavailable', 'The selected image editor is unavailable.', 503);
    }
    validateImageEditOptions(input, model);
    if (input.numberOfImages !== model.maxOutputImages || !input.images.length || input.images.length > model.maxInputImages) {
      throw new ImageEditingError('image_edit_invalid_request', 'FLUX 3.1 edits one to four reference images and returns one image.');
    }
    if (input.images.some(image => !model.inputFormats.includes(image.mimeType) || !image.data.length || image.data.length > 20_000_000)) {
      throw new ImageEditingError('image_edit_invalid_request', 'FLUX 3.1 accepts JPEG, PNG and WebP references up to 20 MB each.');
    }
    if (input.mask && (input.mask.mimeType !== 'image/png' || !input.mask.data.length || input.mask.data.length > 20_000_000)) {
      throw new ImageEditingError('image_edit_invalid_request', 'FLUX 3.1 requires a PNG mask up to 20 MB.');
    }
    const { abortSignal } = input;
    abortSignal.throwIfAborted();
    const references = input.mask ? [await orientMaskTarget(input.images[0], abortSignal), ...input.images.slice(1)] : input.images;
    const outputFormat = input.outputFormat ?? 'png';
    const [width, height] = input.size.split('x').map(Number);
    const body = {
      prompt: input.prompt,
      images: references.map(image => `data:${image.mimeType};base64,${image.data.toString('base64')}`),
      ...(input.mask ? { mask: `data:image/png;base64,${input.mask.data.toString('base64')}` } : {}),
      ...(input.size === 'auto' ? { aspect_ratio: 'match_first_image', resolution: 'match_first_image' } : { width, height }),
      output_format: outputFormat,
    };
    let sample: string;
    try {
      sample = await requestBflImage(flux31, apiKey, body, abortSignal);
    } catch (error) {
      abortSignal.throwIfAborted();
      throw editRequestFailure(error);
    }
    try {
      abortSignal.throwIfAborted();
      if (new URL(sample).protocol !== 'https:') throw invalidOutput();
      const { buffer } = await this.mediaFetcher.fetch(sample, {
        defaultMimeType: `image/${outputFormat}`, maximumBytes: 20_000_000, timeoutMs: 30_000, abortSignal,
      });
      abortSignal.throwIfAborted();
      const image = await validateImageOutputBytes(buffer, outputFormat, invalidOutput, flux31Capabilities.customSize.maxPixels);
      abortSignal.throwIfAborted();
      return [image];
    } catch {
      abortSignal.throwIfAborted();
      throw invalidOutput();
    }
  }
}

/** Keep the first source in the same display orientation as its painted pixels. */
async function orientMaskTarget(target: ImageEditBytes, signal: AbortSignal): Promise<ImageEditBytes> {
  try {
    const decoder = sharp(target.data, { failOn: 'warning' });
    const { orientation } = await decoder.metadata();
    signal.throwIfAborted();
    if (!orientation || orientation === 1) return target;
    const data = await decoder.autoOrient().png().toBuffer();
    signal.throwIfAborted();
    if (data.length <= 20_000_000) return { data, mimeType: 'image/png' };
  } catch {
    signal.throwIfAborted();
  }
  throw new ImageEditingError('image_edit_invalid_request', 'The oriented image must fit the FLUX 3.1 20 MB source limit.');
}

function editRequestFailure(error: unknown): ImageEditingError {
  if (error instanceof BlackForestLabsRequestError) {
    if (error.reason === 'moderated') return new ImageEditingError('image_edit_content_filtered', 'Black Forest Labs declined this edit under its content policy.');
    if (error.reason === 401 || error.reason === 403) return new ImageEditingError('image_edit_access_denied', 'Black Forest Labs denied access to the editor.', 502);
    if (error.reason === 402 || error.reason === 429) return new ImageEditingError('image_edit_rate_limited', 'Black Forest Labs is rate limited or has insufficient credits.', 429);
    if (error.reason >= 400 && error.reason < 500) return new ImageEditingError('image_edit_provider_rejected', 'Black Forest Labs rejected this edit request.');
  }
  return new ImageEditingError('image_edit_outcome_unknown', 'Black Forest Labs did not confirm the image edit. It was not automatically retried.', 502);
}

function invalidOutput(): ImageEditingError {
  return new ImageEditingError('image_edit_invalid_output', 'Black Forest Labs did not return a usable image in the requested format.', 502);
}
