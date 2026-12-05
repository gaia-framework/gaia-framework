import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import { alibabaWorkspace } from '../../alibaba/AlibabaWorkspace.js';
import { boundedImageFetch, decodeImageOutput } from '../ImageOutputBytes.js';
import { ImageEditingError, imageEditSizes, type ImageEditModelInfo } from '../../../../domain/models/images/ImageEditing.js';
import { validateImageSize } from '../../../../domain/models/images/ImageOutputOptions.js';
import { validateGenerationOutputOptions } from '../../../../domain/services/media/ImageGenerationOptionsPolicy.js';
import { validateImageEditOptions } from '../../../../domain/services/media/ImageEditPolicy.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageEditingProvider } from '../../../../domain/ports/ai/images/ImageEditingProvider.js';

const modelId = 'alibaba/qwen-image-3.0';
const capabilities = { outputFormats: ['png'], sizes: imageEditSizes, maxOutputImages: 1,
  customSize: { multiple: 1, maxEdge: 5792, minPixels: 512 ** 2, maxPixels: 2048 ** 2, maxAspectRatio: 8 } };
const editor: ImageEditModelInfo = {
  id: modelId, provider: 'alibaba', displayName: 'Qwen Image 3.0', sizes: imageEditSizes,
  sizeBehavior: 'dimensions', supportsMask: false, maxInputImages: 3, maxOutputImages: 1,
  inputFormats: ['image/png', 'image/jpeg', 'image/webp'], capabilities,
};
const imageResponse = z.object({ data: z.tuple([z.object({ b64_json: z.string() })]) });
const invalid = () => new ImageEditingError('image_edit_invalid_output', 'Alibaba returned invalid image data.', 502);

async function requestImage(config: ConfigService, prompt: string, size: string, signal?: AbortSignal, images?: string[]) {
  const workspace = alibabaWorkspace(config, 'images');
  if (!workspace) throw new ImageEditingError('image_edit_unavailable', 'Alibaba image generation is disabled.', 503);

  const timeout = AbortSignal.timeout(180_000);
  const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const response = await boundedImageFetch(invalid)(workspace.baseURL + '/images/generations', {
    method: 'POST', signal: abortSignal, redirect: 'error',
    headers: { Authorization: 'Bearer ' + workspace.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen-image-3.0', prompt, size, n: 1, response_format: 'b64_json', image: images }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ImageEditingError(
      'image_edit_provider_rejected',
      'Alibaba rejected the image request (HTTP ' + response.status + ').',
      response.status
    );
  }

  const result = imageResponse.safeParse(await response.json());
  if (!result.success) throw invalid();

  const bytes = await decodeImageOutput(result.data.data[0].b64_json, 'png', invalid);
  abortSignal.throwIfAborted();

  return bytes;
}

@injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'alibaba';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  getModels() {
    return alibabaWorkspace(this.config, 'images') ? [{ id: modelId, providerModel: 'qwen-image-3.0', provider: 'Alibaba Cloud',
      displayName: editor.displayName, type: 'image' as const, capabilities }] : [];
  }

  async generateImages(input: GenerateImageParams) {
    if ((input.model ?? modelId) !== modelId || (input.numberOfImages ?? 1) !== 1 || !input.prompt.trim()) {
      throw new Error('Select Qwen Image 3.0 and provide a prompt for one image.');
    }

    validateGenerationOutputOptions(input, capabilities);
    const size = input.size ?? 'auto';
    validateImageSize(size, imageEditSizes, capabilities.customSize);

    const image = await requestImage(this.config, input.prompt, size, input.abortSignal);

    return ['data:image/png;base64,' + image.data.toString('base64')];
  }
}

@injectable()
export class QwenImageEditingProvider implements ImageEditingProvider {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  getModels() {
    return alibabaWorkspace(this.config, 'images') ? [editor] : [];
  }

  async editImages(input: Parameters<ImageEditingProvider['editImages']>[0]) {
    validateImageEditOptions(input, editor);
    if (input.model !== modelId || input.mask || input.numberOfImages !== 1 || !input.images.length || input.images.length > 3) {
      throw new ImageEditingError(
        'image_edit_invalid_request',
        'Qwen Image 3.0 accepts one to three references and returns one unmasked edit.'
      );
    }

    const images = input.images.map(image => {
      if (!editor.inputFormats.includes(image.mimeType) || !image.data.length || image.data.length > 10_000_000) {
        throw new ImageEditingError('image_edit_invalid_request', 'Qwen accepts JPEG, PNG or WebP references up to 10 MB each.');
      }

      return 'data:' + image.mimeType + ';base64,' + image.data.toString('base64');
    });

    return [await requestImage(this.config, input.prompt, input.size, input.abortSignal, images)];
  }
}
