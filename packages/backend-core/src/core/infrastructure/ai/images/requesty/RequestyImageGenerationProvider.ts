import OpenAI from 'openai';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageGenerationModelInfo } from '../../../../domain/models/images/ImageGenerationModelInfo.js';
import { imageEditSizes } from '../../../../domain/models/images/ImageEditing.js';
import { validateImageOutputOptions, validateImageSize } from '../../../../domain/models/images/ImageOutputOptions.js';
import { classifyAIExecutionFailure, createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import CoreTypes from '../../../di/types.js';
import { REQUESTY_API_URL } from '../../llm/providers/requesty/RequestyCatalog.js';
import { boundedImageFetch, decodeImageOutput } from '../ImageOutputBytes.js';
import { openAIImageOutputParams } from '../openai/OpenAIImageModels.js';
import { requestyImage, requestyImageCapabilities } from './RequestyImageModel.js';

@injectable()
export class RequestyImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'requesty';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get apiKey() {
    if (!this.config.getOptionalBoolean(requestyImage.config + '.enabled')) {
      return undefined;
    }

    return this.config.getOptionalString(requestyImage.config + '.apiKey')?.trim();
  }

  getModels(): ImageGenerationModelInfo[] {
    if (!this.apiKey) {
      return [];
    }

    return [{
      id: requestyImage.id,
      providerModel: requestyImage.providerModel,
      displayName: requestyImage.displayName,
      type: 'image',
      provider: 'Requesty',
      capabilities: { ...requestyImageCapabilities, sizes: imageEditSizes, maxOutputImages: 1 },
    }];
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const apiKey = this.apiKey;

    if (!apiKey) {
      throw createAIExecutionFailure('provider_unavailable');
    }

    if (
      (params.model && params.model !== requestyImage.id) ||
      !params.prompt.trim() ||
      (params.numberOfImages ?? 1) !== 1
    ) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    const size = params.size ?? 'auto';
    validateImageSize(size, imageEditSizes);
    validateImageOutputOptions(params, requestyImageCapabilities);

    const deadline = AbortSignal.timeout(180_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    const invalidOutput = () => createAIExecutionFailure('provider_unavailable');

    const client = new OpenAI({
      apiKey,
      baseURL: this.config.getOptionalString(requestyImage.config + '.apiUrl') || REQUESTY_API_URL,
      maxRetries: 0,
      logLevel: 'off',
      fetch: boundedImageFetch(invalidOutput),
    });

    try {
      const response = await client.images.generate({
        model: requestyImage.providerModel,
        prompt: params.prompt,
        n: 1,
        size,
        response_format: 'b64_json',
        ...openAIImageOutputParams(params),
      } as OpenAI.Images.ImageGenerateParamsNonStreaming, { signal });

      if (response.data?.length !== 1) {
        throw invalidOutput();
      }

      const output = await decodeImageOutput(response.data[0].b64_json, params.outputFormat ?? 'png', invalidOutput);
      signal.throwIfAborted();

      return ['data:' + output.mimeType + ';base64,' + output.data.toString('base64')];
    } catch (error) {
      if (params.abortSignal?.aborted) {
        throw createAIExecutionFailure('operation_cancelled');
      }

      if (deadline.aborted) {
        throw createAIExecutionFailure('provider_timeout');
      }

      throw classifyAIExecutionFailure(error);
    }
  }
}
