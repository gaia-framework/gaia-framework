import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import sharp from 'sharp';
import CoreTypes from '../../../di/types.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { ImageEditingError } from '../../../../domain/models/images/ImageEditing.js';
import { validateImageOutputOptions, validateImageSize, ImageOutputValidationError } from '../../../../domain/models/images/ImageOutputOptions.js';
import type { ImageEditBytes, ImageEditingProvider } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import { addIdeogramFile, ideogramConnection, IdeogramError, ideogramForm, mediaUrls, type IdeogramApi } from '../../ideogram/IdeogramApi.js';
import { IDEOGRAM_MAX_IMAGES, imageCapabilities, ideogramEditModel, ideogramImages, ideogramSize } from './IdeogramImageModels.js';
import type { ImageLayerizationProvider, LayerizationOptions } from '../../../../domain/ports/ai/images/ImageLayerizationProvider.js';
import { prepareIdeogramDesign } from './IdeogramDesign.js';
import { prepareIdeogramLayers } from './IdeogramLayers.js';

const defaultModel = 'ideogram/ideogram-4-6';

function getProfile(model: string) {
  const key = model.startsWith('ideogram/') ? model.slice('ideogram/'.length) : '';
  const profile = ideogramImages.get(key);
  if (!profile) throw new IdeogramError(400, 'Choose an available Ideogram image model.');
  return { key, profile };
}

function requestFields(params: GenerateImageParams) {
  const count = params.numberOfImages ?? 1;
  if (!params.prompt?.trim() || params.prompt.length > 16_000 || !Number.isInteger(count)
    || count < 1 || count > IDEOGRAM_MAX_IMAGES) {
    throw new IdeogramError(400, 'Provide a prompt and request between one and four Ideogram images.');
  }
  return {
    prompt: params.prompt,
    ...(count > 1 && { num_images: count }),
    ...(params.quality && { quality: params.quality }),
    ...(params.background && { background: params.background }),
  };
}

function layerizationMode(key: string) {
  if (key === 'ideogram-4-6') return 'design' as const;
  if (key === 'ideogram-3') return 'text' as const;
  return undefined;
}

function editError(error: unknown): ImageEditingError {
  if (error instanceof ImageEditingError) return error;
  if (error instanceof IdeogramError) return new ImageEditingError('image_edit_provider_rejected', error.message, error.status);
  if (error instanceof ImageOutputValidationError) return new ImageEditingError('image_edit_invalid_request', error.message);
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new ImageEditingError('image_edit_timeout', 'Ideogram timed out.', 504);
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new ImageEditingError('image_edit_cancelled', 'The Ideogram request stopped waiting.', 499);
  }
  return new ImageEditingError('image_edit_provider_failed', 'Ideogram could not complete the image request.', 502);
}

function imageFailure(error: unknown): AIExecutionFailure {
  const mapped = editError(error);
  return new AIExecutionFailure({
    code: 'provider_request_rejected', category: mapped.statusCode < 500 ? 'invalid_input' : 'provider_unavailable',
    statusCode: mapped.statusCode, retryable: false, message: mapped.message,
  });
}

async function fetchPng(media: RemoteMediaFetcher, url: string, signal: AbortSignal) {
  const { buffer } = await media.fetch(url, {
    defaultMimeType: 'image/png', maximumBytes: 30 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
  });
  const png = await sharp(buffer).rotate().png().toBuffer();
  signal.throwIfAborted();
  return { data: png, mimeType: 'image/png' };
}

function toDataUrl(image: ImageEditBytes) {
  return 'data:' + image.mimeType + ';base64,' + image.data.toString('base64');
}

@injectable()
export class IdeogramImageGenerationProvider implements ImageGenerationProvider, ImageLayerizationProvider {
  readonly id = 'ideogram';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!ideogramConnection(this.config, 'images')) return [];
    const editing = this.config.getOptionalBoolean('ai.images.editing.enabled');
    return Array.from(ideogramImages, ([key, profile]) => ({
      id: 'ideogram/' + key, provider: 'Ideogram', providerModel: key,
      displayName: profile.displayName,
      type: 'image' as const,
      capabilities: {
        ...imageCapabilities(profile),
        sourceOperations: editing ? ['upscale', 'cutout'] as const : undefined,
        upscaleSizes: editing ? ['2x', '4x', '8x'] : undefined,
        supportsLayerEditor: editing || undefined,
        layerization: editing ? layerizationMode(key) : undefined,
      },
    }));
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    try {
      const api = this.connection();
      const { key, profile } = getProfile(params.model ?? defaultModel);
      const caps = imageCapabilities(profile);
      validateImageOutputOptions(params, caps);
      validateImageSize(params.size ?? 'auto', caps?.sizes ?? ['auto'], caps?.customSize);
      if (profile.sizeParam === 'size' && params.size?.includes('x') && params.size.split('x').some(edge => Number(edge) < 256)) {
        throw new ImageOutputValidationError('Ideogram image dimensions must each be at least 256 pixels.');
      }
      const fields = { ...requestFields(params), ...ideogramSize(profile, params.size) };
      const signal = AbortSignal.any([AbortSignal.timeout(180_000), ...(params.abortSignal ? [params.abortSignal] : [])]);
      const result = await api.request('/image/generate/' + key, signal, fields);
      const urls = mediaUrls(result, params.numberOfImages ?? 1);
      const images = await Promise.all(urls.map(url => fetchPng(this.media, url, signal)));
      return images.map(toDataUrl);
    } catch (error) {
      throw imageFailure(error);
    }
  }

  async generateFromSource(params: GenerateImageParams, image: ImageEditBytes): Promise<string[]> {
    try {
      const api = this.connection();
      getProfile(params.model ?? defaultModel);
      const { route, form } = sourceRequest(params);
      addIdeogramFile(form, 'image', image);
      const signal = params.abortSignal ?? AbortSignal.timeout(180_000);
      const result = await api.request(route, signal, form);
      const [url] = mediaUrls(result, 1);
      return [toDataUrl(await fetchPng(this.media, url, signal))];
    } catch (error) {
      throw imageFailure(error);
    }
  }

  async layerize(image: ImageEditBytes, options: LayerizationOptions, signal: AbortSignal) {
    if (options.model === 'ideogram/ideogram-3') {
      // The text-only adapter rejects results without a non-empty text block.
      const svg = await this.createLayerDocument(image, signal);
      return { svg, hasEditableText: true };
    }
    if (options.model !== defaultModel) {
      throw new ImageEditingError('image_edit_unavailable', 'Unsupported Ideogram layer model.');
    }

    try {
      return await prepareIdeogramDesign(this.connection(), this.media, image, options, signal);
    } catch (error) {
      throw editError(error);
    }
  }

  async createLayerDocument(image: ImageEditBytes, signal: AbortSignal): Promise<string> {
    try {
      return await prepareIdeogramLayers(this.connection(), this.media, image, signal);
    } catch (error) {
      throw editError(error);
    }
  }

  private connection() {
    const api = ideogramConnection(this.config, 'images');
    if (!api) throw new IdeogramError(503, 'Ideogram images are disabled.');
    return api;
  }
}

function sourceRequest(params: GenerateImageParams) {
  if (params.operation === 'cutout' && (!params.size || params.size === 'auto')) {
    return { route: '/image/remove-background/ideogram-1', form: ideogramForm({ private: true }) };
  }
  if (params.operation !== 'upscale' || (params.size && !['2x', '4x', '8x'].includes(params.size))) {
    throw new IdeogramError(422, 'Use automatic sizing for background removal, or select 2×, 4×, or 8× to upscale.');
  }
  const scale = params.size ?? '2x';
  // The provider spells the scale prefix-first, even though GAIA displays it as 2×.
  return { route: '/image/upscale/topaz-standard-2', form: ideogramForm({ upscale_factor: 'x' + scale[0] }) };
}

type EditInput = Parameters<ImageEditingProvider['editImages']>[0];

function editRequest(input: EditInput, key: string, profile: NonNullable<ReturnType<typeof ideogramImages.get>>) {
  const { images } = input;
  const model = ideogramEditModel(key, profile);
  if (!profile.edit || !images.length || images.length > model.maxInputImages || (input.mask && (!profile.mask || profile.edit === 'precise-edit' && images.length > 4))) {
    throw new IdeogramError(400, 'This Ideogram editor does not accept the selected sources or mask.');
  }
  validateImageEditOptions(input, model);
  if (profile.edit === 'inpaint' && !input.mask) {
    return { path: '/image/remix/' + key, form: ideogramForm(requestFields(input)) };
  }
  const fields = { ...requestFields(input), ...ideogramSize(profile, input.size) };
  return { path: '/image/' + profile.edit + '/' + key, form: ideogramForm(fields) };
}

async function submitEdit(api: IdeogramApi, input: EditInput) {
  const { key, profile } = getProfile(input.model);
  const { path, form } = editRequest(input, key, profile);
  if (profile.edit === 'generate') {
    input.images.forEach(image => addIdeogramFile(form, 'images', image));
  } else {
    addIdeogramFile(form, 'image', input.images[0]);
    input.images.slice(1).forEach(image => addIdeogramFile(form, 'reference_images', image));
  }
  if (input.mask) {
    const mask = profile.mask === 'black'
      ? { data: await sharp(input.mask.data).negate({ alpha: false }).png().toBuffer(), mimeType: 'image/png' }
      : input.mask;
    addIdeogramFile(form, 'mask', mask);
  }
  return mediaUrls(await api.request(path, input.abortSignal, form), input.numberOfImages);
}

@injectable()
export class IdeogramImageEditingProvider implements ImageEditingProvider {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!ideogramConnection(this.config, 'images')) return [];
    return Array.from(ideogramImages).filter(([, profile]) => profile.edit).map(([key, profile]) => ideogramEditModel(key, profile));
  }

  async editImages(input: EditInput): Promise<ImageEditBytes[]> {
    try {
      const api = ideogramConnection(this.config, 'images');
      if (!api) throw new IdeogramError(503, 'Ideogram images are disabled.');
      const urls = await submitEdit(api, input);
      return await Promise.all(urls.map(url => fetchPng(this.media, url, input.abortSignal)));
    } catch (error) {
      throw editError(error);
    }
  }
}
