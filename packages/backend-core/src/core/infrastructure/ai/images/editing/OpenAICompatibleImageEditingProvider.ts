import OpenAI, { toFile } from 'openai';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import { ImageEditingError, imageEditSizes, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import type { ImageEditingProvider, ImageEditBytes } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';
import { boundedImageFetch, decodeImageOutput } from '../ImageOutputBytes.js';
import { openAIEditModels, openAIImageCapabilities, openAIImageOutputParams } from '../openai/OpenAIImageModels.js';
import { resolvePaintedEditSize, validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import { prepareOpenAIMaskedEdit } from './OpenAIImageEditMask.js';
import { REQUESTY_API_URL } from '../../llm/providers/requesty/RequestyCatalog.js';
import { requestyImageConfig, requestyImageRoutes, requestyImageSize } from '../requesty/RequestyImageModel.js';

const definitions = {
  requesty: { config: requestyImageConfig, baseURL: REQUESTY_API_URL },
  openai: { id: 'openai/gpt-image-2', model: 'gpt-image-2', displayName: 'GPT Image 2',
    baseURL: 'https://api.openai.com/v1', config: 'ai.llm.providers.openai' },
  meta: { id: 'meta/muse-image-1.0', model: 'muse-image-1.0', displayName: 'Muse Image 1.0',
    baseURL: 'https://api.meta.ai/v1', config: 'ai.images.providers.meta' },
} as const;

const editorDisplayNames: Record<string, string> = {
  'gpt-image-2': 'GPT Image 2',
  'gpt-image-2.5-flare': 'GPT Image 2.5 Flare',
  'gpt-image-2.5-sunburst': 'GPT Image 2.5 Sunburst',
  'gpt-image-2.6-flare': 'GPT Image 2.6 Flare',
  'gpt-image-2.6-sunburst': 'GPT Image 2.6 Sunburst',
};

/** Shared multipart transport only; generation and conversational image adapters are unchanged. */
export class OpenAICompatibleImageEditingProvider implements ImageEditingProvider {
  constructor(private readonly config: ConfigService, private readonly provider: keyof typeof definitions) {}

  getModels(): ImageEditModelInfo[] {
    const definition = definitions[this.provider];

    if (!this.config.getOptionalBoolean(`${definition.config}.enabled`)
      || !this.config.getOptionalString(`${definition.config}.apiKey`)?.trim()) {
      return [];
    }

    if (this.provider === 'requesty') {
      return requestyImageRoutes.map(route => ({
        id: `requesty/${route.model}`,
        provider: 'requesty',
        displayName: `${route.name} (Requesty)`,
        sizes: route.sizes,
        sizeBehavior: 'dimensions',
        supportsMask: route.supportsMask,
        capabilities: route.capabilities,
        inputFormats: ['image/png', 'image/jpeg', 'image/webp'],
        maxInputImages: route.maxInputImages,
        maxOutputImages: route.maxOutputImages,
      }));
    }

    const models = this.provider === 'openai' ? openAIEditModels : [definitions.meta.model];

    return models.map(model => ({
      id: `${this.provider}/${model}`,
      provider: this.provider,
      displayName: this.provider === 'openai' ? (editorDisplayNames[model] ?? model) : definitions.meta.displayName,
      sizes: imageEditSizes,
      sizeBehavior: this.provider === 'meta' ? 'aspect_ratio' : 'dimensions',
      ...(this.provider !== 'meta' ? { supportsMask: true } : {}),
      capabilities: this.provider === 'openai' ? openAIImageCapabilities(model) : { outputFormats: ['png'] },
      inputFormats: ['image/png', 'image/jpeg', 'image/webp'],
      maxInputImages: 4,
      maxOutputImages: 4,
    }));
  }

  async editImages(input: Parameters<ImageEditingProvider['editImages']>[0]): Promise<ImageEditBytes[]> {
    const definition = definitions[this.provider];
    const model = this.getModels().find(model => model.id === input.model);

    if (!model) {
      throw new ImageEditingError('image_edit_unavailable', 'The selected image editor is not configured and available.', 503);
    }

    validateImageEditOptions(input, model);

    if (input.images.length < 1 || input.images.length > model.maxInputImages
      || !Number.isInteger(input.numberOfImages) || input.numberOfImages < 1 || input.numberOfImages > model.maxOutputImages) {
      throw new ImageEditingError('image_edit_invalid_request', 'Unsupported image editing size or image count.');
    }

    if (input.mask && (!model.supportsMask || input.outputFormat === 'gif')) {
      throw new ImageEditingError('image_edit_invalid_request', 'The selected editor and output format must support painted masks.');
    }

    input.abortSignal.throwIfAborted();

    const client = new OpenAI({
      apiKey: this.config.getOptionalString(`${definition.config}.apiKey`)!.trim(),
      baseURL: this.provider === 'requesty'
        ? this.config.getOptionalString(requestyImageConfig + '.apiUrl') || REQUESTY_API_URL
        : definition.baseURL,
      maxRetries: 0,
      timeout: 180_000,
      logLevel: 'off',
      fetch: this.provider === 'meta' ? metaImageEditFetch : boundedImageEditFetch,
    });

    try {
      const masked = input.mask ? await prepareOpenAIMaskedEdit(input.images[0], input.mask, input.abortSignal) : undefined;
      const references = masked ? [masked.target, ...input.images.slice(1)] : input.images;
      const images = await Promise.all(references.map((image, index) => toFile(image.data,
        `reference-${index}.${image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.split('/')[1]}`,
        { type: image.mimeType })));

      const providerModel = model.id.slice(this.provider.length + 1);
      const size = masked ? resolvePaintedEditSize(input.size, model, masked) : input.size;

      const request = {
        model: providerModel,
        image: images.length === 1 ? images[0] : images,
        prompt: input.prompt,
        ...(masked ? { mask: await toFile(masked.mask, 'mask.png', { type: 'image/png' }) } : {}),
        ...(this.provider === 'requesty' ? { response_format: 'b64_json' as const } : {}),
        n: input.numberOfImages,
        size: this.provider === 'requesty' ? requestyImageSize(providerModel, size) : size,
        ...(this.provider === 'meta' ? { response_format: 'b64_json' as const, output_format: 'png' as const } : openAIImageOutputParams(input)),
      };

      // The installed SDK predates some documented GPT Image quality and animation fields.
      const response = await client.images.edit(request as OpenAI.Images.ImageEditParamsNonStreaming, { signal: input.abortSignal });

      if (response.data?.length !== input.numberOfImages) {
        throw invalidOutput();
      }

      const result: ImageEditBytes[] = [];
      for (const image of response.data) {
        input.abortSignal.throwIfAborted();
        result.push(await decodeImageOutput(image.b64_json, input.outputFormat ?? 'png', invalidOutput));
      }

      input.abortSignal.throwIfAborted();
      return result;
    } catch (error) {
      if (input.abortSignal.aborted) throw input.abortSignal.reason;
      if (error instanceof ImageEditingError) throw error;
      const status = error instanceof OpenAI.APIError ? error.status : undefined;
      if (status === 401 || status === 403) throw new ImageEditingError('image_edit_access_denied', 'The image provider denied access to the selected editor.', 502);
      if (status === 429) throw new ImageEditingError('image_edit_rate_limited', 'The image provider is rate limited or has insufficient quota.', 429);
      if (error instanceof OpenAI.APIError && ['content_policy_violation', 'moderation_blocked'].includes(error.code ?? '')) {
        throw new ImageEditingError('image_edit_content_filtered', 'The image provider declined this edit under its content policy.', 422);
      }
      if (status && status >= 400 && status < 500) throw new ImageEditingError('image_edit_provider_rejected', 'The image provider rejected this edit request.', 422);
      throw new ImageEditingError('image_edit_outcome_unknown', 'The provider did not confirm the image edit. It was not automatically retried.', 502);
    }
  }
}

@injectable()
export class OpenAIImageEditingProvider extends OpenAICompatibleImageEditingProvider {
  constructor(@inject(CoreTypes.ConfigService) config: ConfigService) { super(config, 'openai'); }
}

@injectable()
export class MetaImageEditingProvider extends OpenAICompatibleImageEditingProvider {
  constructor(@inject(CoreTypes.ConfigService) config: ConfigService) { super(config, 'meta'); }
}

@injectable()
export class RequestyImageEditingProvider extends OpenAICompatibleImageEditingProvider {
  constructor(@inject(CoreTypes.ConfigService) config: ConfigService) {
    super(config, 'requesty');
  }
}

function invalidOutput() {
  return new ImageEditingError('image_edit_invalid_output', 'The provider did not return the requested valid images. Output may be missing, malformed, or filtered.', 502);
}

async function metaImageEditFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  // Meta accepts repeated `image` multipart fields, not the JS SDK's `image[]` spelling.
  if (init?.body instanceof FormData && init.body.has('image[]')) {
    const form = new FormData();
    init.body.forEach((value, key) => form.append(key === 'image[]' ? 'image' : key, value));
    return boundedImageFetch(invalidOutput)(input, { ...init, body: form });
  }
  return boundedImageFetch(invalidOutput)(input, init);
}

async function boundedImageEditFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  return boundedImageFetch(invalidOutput)(input, init);
}
