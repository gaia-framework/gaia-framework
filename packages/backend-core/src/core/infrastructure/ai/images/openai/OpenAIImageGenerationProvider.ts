import { inject, injectable, optional } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageGenerationModelInfo } from '../../../../domain/models/images/ImageGenerationModelInfo.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { ImageOutputValidationError } from '../../../../domain/models/images/ImageOutputOptions.js';
import CoreTypes from '../../../di/types.js';
import { boundedImageFetch, decodeImageOutput } from '../ImageOutputBytes.js';
import { openAIImageModels, openAIImageCapabilities, openAIImageSizes, openAIImageOutputParams, validateOpenAIImageRequest } from './OpenAIImageModels.js';

@injectable()
export class OpenAIImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'openai';
  constructor(@inject(CoreTypes.OpenAI) private readonly openai: OpenAI,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService) {}

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    // The SDK's fetch timeout ends at response headers; bound body consumption and validation too.
    const deadline = AbortSignal.timeout(180_000);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    try {
      params.abortSignal?.throwIfAborted();
      if (!this.isConfigured()) throw failure('provider_unavailable', 'not_configured', 503,
        'OpenAI image generation is disabled or missing configured credentials.');
      const model = this.getModels().find(value => value.id === (params.model ?? 'openai/gpt-image-2.5-flare'));
      if (!model) throw new ImageOutputValidationError('The selected OpenAI image model is not supported.');
      validateOpenAIImageRequest(model.providerModel, params);
      params.abortSignal?.throwIfAborted();
      const isGPT = model.providerModel.startsWith('gpt-image-');
      const request = { model: model.providerModel, prompt: params.prompt, n: params.numberOfImages ?? 1,
        size: params.size ?? (isGPT ? 'auto' : '1024x1024'),
        ...(isGPT ? openAIImageOutputParams(params) : { response_format: params.responseFormat === 'base64' ? 'b64_json' : 'url' }) };
      const client = this.openai.withOptions({ maxRetries: 0, timeout: 180_000, logLevel: 'off', fetch: boundedImageFetch(invalidOutput) });
      // The installed SDK predates some documented GPT Image quality and animation fields.
      const result = await client.images.generate(request as OpenAI.Images.ImageGenerateParamsNonStreaming, { signal });
      if (result.data?.length !== (params.numberOfImages ?? 1)) throw invalidOutput();
      const images: string[] = [];
      for (const image of result.data) {
        signal.throwIfAborted();
        if (!isGPT && params.responseFormat !== 'base64') {
          if (!image.url || !URL.canParse(image.url) || new URL(image.url).protocol !== 'https:') throw invalidOutput();
          images.push(image.url);
        } else {
          const output = await decodeImageOutput(image.b64_json, params.outputFormat ?? 'png', invalidOutput);
          images.push(`data:${output.mimeType};base64,${output.data.toString('base64')}`);
        }
      }
      signal.throwIfAborted();
      return images;
    } catch (error) {
      if (deadline.aborted && !params.abortSignal?.aborted) throw failure('provider_timeout', 'timeout', 504,
        'Image generation timed out. The outcome is unconfirmed; no automatic retry was performed.');
      throw normalizeGenerationError(error, params.abortSignal);
    }
  }

  getModels(): ImageGenerationModelInfo[] {
    if (!this.isConfigured()) return [];
    return openAIImageModels.map(model => ({ id: `openai/${model}`, providerModel: model,
      displayName: `${model} (OpenAI)`, provider: 'OpenAI', type: 'image',
      capabilities: { ...openAIImageCapabilities(model), sizes: openAIImageSizes(model), maxOutputImages: model === 'dall-e-3' ? 1 : 10 } }));
  }

  private isConfigured(): boolean {
    return !this.config || (this.config.getOptionalBoolean('ai.llm.providers.openai.enabled') === true
      && Boolean(this.config.getOptionalString('ai.llm.providers.openai.apiKey')?.trim()));
  }
}

function invalidOutput() {
  return failure('provider_unavailable', 'invalid_response', 502, 'OpenAI did not return the requested valid images. Output may be missing, filtered, or malformed.');
}
function failure(code: AIExecutionFailure['code'], category: string, statusCode: number, message: string) {
  return new AIExecutionFailure({ code, category, statusCode, message, retryable: false });
}
function normalizeGenerationError(error: unknown, signal?: AbortSignal): AIExecutionFailure {
  if (signal?.aborted) return failure('operation_cancelled', 'cancelled', 499, 'Image generation was cancelled. No automatic retry was performed.');
  if (error instanceof AIExecutionFailure) return error;
  if (error instanceof ImageOutputValidationError) return failure('provider_request_rejected', 'invalid_input', 422, error.message);
  if (error instanceof OpenAI.APIConnectionTimeoutError) return failure('provider_timeout', 'timeout', 504, 'Image generation timed out. The outcome is unconfirmed; no automatic retry was performed.');
  const status = error instanceof OpenAI.APIError ? error.status : undefined;
  if (status === 401) return failure('provider_authentication_failed', 'authentication', 502, 'OpenAI rejected the configured image credentials.');
  if (status === 403) return failure('provider_access_denied', 'access', 502, 'OpenAI denied access to the selected image model.');
  if (status === 404) return failure('provider_model_unavailable', 'model_unavailable', 422, 'The selected image model is unavailable to this OpenAI account.');
  if (status === 429) return failure('provider_rate_limited', 'quota', 429, 'OpenAI image generation is rate limited or has insufficient quota.');
  if (error instanceof OpenAI.APIError && ['content_policy_violation', 'moderation_blocked'].includes(error.code ?? '')) {
    return failure('provider_request_rejected', 'content_policy', 422, 'OpenAI declined this image request under its content policy.');
  }
  if (status && status >= 400 && status < 500) return failure('provider_request_rejected', 'request_rejected', 422, 'OpenAI rejected this image request. Check its settings and content requirements.');
  return failure('provider_unavailable', 'outcome_unknown', 502, 'OpenAI did not confirm image generation. No automatic retry was performed.');
}
