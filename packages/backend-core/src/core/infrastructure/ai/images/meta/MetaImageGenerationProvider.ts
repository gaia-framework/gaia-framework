import OpenAI from 'openai';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { ImageOutputValidationError, validateImageOutputOptions, validateImageReferenceTags, validateImageSize } from '../../../../domain/models/images/ImageOutputOptions.js';
import { normalizeMetaError } from '../../llm/providers/meta/MetaErrorPolicy.js';
import { metaSafetyIdentifier } from '../../meta/MetaSafetyIdentifier.js';
import { boundedImageFetch, decodeImageOutput } from '../ImageOutputBytes.js';
import { metaImageBaseUrl, metaImageConfig, museImage1, museImage2 } from './MetaImageModels.js';

const models = [museImage1, museImage2];

@injectable()
export class MetaImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'meta';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  getModels() {
    return this.config.getOptionalBoolean(metaImageConfig + '.enabled')
      && this.config.getOptionalString(metaImageConfig + '.apiKey')?.trim()
      ? [...models] : [];
  }

  async generateImages(params: GenerateImageParams, userId?: string): Promise<string[]> {
    const apiKey = this.config.getOptionalString(metaImageConfig + '.apiKey')?.trim();
    if (!apiKey || !this.getModels().length) {
      throw new AIExecutionFailure({
        code: 'provider_unavailable', category: 'configuration', statusCode: 503, retryable: false,
        message: 'Meta image generation is not configured and enabled.',
      });
    }

    const deadline = AbortSignal.timeout(180_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;

    try {
      signal.throwIfAborted();
      const request = generationRequest(params, userId);
      const client = new OpenAI({
        apiKey,
        baseURL: metaImageBaseUrl(this.config),
        timeout: 180_000,
        maxRetries: 0,
        logLevel: 'off',
        fetch: boundedImageFetch(invalidImageOutput, fetch,
          request.model === museImage2.providerModel ? request.n : undefined),
      });

      // The SDK types only list OpenAI dimensions. Muse accepts exact, non-preset sizes.
      const result = await client.images.generate(request as OpenAI.Images.ImageGenerateParamsNonStreaming, { signal });
      if (result.data?.length !== request.n) throw invalidImageOutput();

      const images: string[] = [];
      for (const image of result.data) {
        signal.throwIfAborted();
        const output = await decodeImageOutput(image.b64_json, request.output_format, invalidImageOutput);
        // The decoder verified canonical base64. Reuse it rather than allocating a second copy per image.
        images.push(`data:${output.mimeType};base64,${image.b64_json}`);
      }

      signal.throwIfAborted();
      return images;
    } catch (error) {
      if (error instanceof ImageOutputValidationError) {
        throw new AIExecutionFailure({
          code: 'provider_request_rejected', category: 'invalid_input', statusCode: 422,
          retryable: false, message: error.message,
        });
      }
      if (deadline.aborted && !params.abortSignal?.aborted) {
        throw new AIExecutionFailure({
          code: 'provider_timeout', category: 'timeout', statusCode: 504, retryable: false,
          message: 'Meta image generation timed out. The outcome is unconfirmed. No automatic retry was performed.',
        });
      }

      throw normalizeMetaError(error);
    }
  }
}

function generationRequest(params: GenerateImageParams, userId?: string) {
  const name = params.model ?? museImage1.id;
  const selected = models.find(model => name === model.id || name === model.providerModel);
  if (!selected || !params.prompt?.trim()) {
    throw new ImageOutputValidationError('Choose a supported Meta image model and enter a prompt.');
  }

  const count = params.numberOfImages ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > selected.capabilities.maxOutputImages) {
    throw new ImageOutputValidationError('Choose between 1 and 10 images.');
  }

  const size = params.size ?? (selected === museImage2 ? 'auto' : '1024x1024');
  validateImageSize(size, selected.capabilities.sizes, selected === museImage2 ? museImage2.capabilities.customSize : undefined);
  validateImageOutputOptions(params, selected.capabilities);
  if (selected === museImage2) validateImageReferenceTags(params.prompt, 0, museImage2.capabilities.referenceTagPrefix);

  return {
    model: selected.providerModel,
    prompt: params.prompt,
    n: count,
    size,
    response_format: 'b64_json',
    output_format: params.outputFormat ?? 'png',
    safety_identifier: metaSafetyIdentifier(userId),
  };
}

function invalidImageOutput(): AIExecutionFailure {
  return new AIExecutionFailure({
    code: 'provider_unavailable', category: 'invalid_response', statusCode: 502, retryable: false,
    message: 'Meta did not return the requested number of valid images. Output may be missing or filtered.',
  });
}
