import OpenAI from 'openai';
import sharp from 'sharp';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../di/types.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { normalizeMetaError } from '../../llm/providers/meta/MetaErrorPolicy.js';

const model = { id: 'meta/muse-image-1.0', providerModel: 'muse-image-1.0', displayName: 'Muse Image 1.0', provider: 'Meta', type: 'image' as const };
const sizes = new Set(['auto', '1024x1024', '1536x1024', '1024x1536', '1792x1024', '1024x1792']);

@injectable()
export class MetaImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'meta';
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}
  getModels() { return this.config.getOptionalBoolean('ai.images.providers.meta.enabled') ? [model] : []; }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const count = params.numberOfImages ?? 1;
    const size = params.size ?? '1024x1024';
    if (![undefined, model.id, model.providerModel].includes(params.model) || !sizes.has(size)
      || !Number.isSafeInteger(count) || count < 1 || count > 10 || !params.prompt?.trim()) {
      throw new AIExecutionFailure({ code: 'provider_request_rejected', category: 'request_rejected',
        statusCode: 422, retryable: false, message: 'Invalid Meta image model, prompt, count (1–10), or aspect ratio.' });
    }
    const apiKey = this.config.getOptionalString('ai.images.providers.meta.apiKey')?.trim();
    if (!apiKey || !this.getModels().length) throw new AIExecutionFailure({ code: 'provider_unavailable', category: 'configuration',
      statusCode: 503, retryable: false, message: 'Meta image generation is not configured and enabled.' });
    try {
      const client = new OpenAI({ apiKey, baseURL: 'https://api.meta.ai/v1', timeout: 120_000, maxRetries: 0, logLevel: 'off', fetch: boundedImageFetch });
      const result = await client.images.generate({ model: model.providerModel, prompt: params.prompt, n: count,
        size: size as OpenAI.Images.ImageGenerateParamsNonStreaming['size'], response_format: 'b64_json', output_format: 'png' },
      { signal: params.abortSignal });
      if (result.data?.length !== count) throw invalidImageOutput();
      return await Promise.all(result.data.map(async image => {
        if (!image.b64_json || image.b64_json.length > 28_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.b64_json)) throw invalidImageOutput();
        const bytes = Buffer.from(image.b64_json, 'base64');
        if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw invalidImageOutput();
        // Decode under a pixel cap before the common media service persists the image.
        const verified = await sharp(bytes, { limitInputPixels: 16_777_216 }).png().toBuffer().catch(() => { throw invalidImageOutput(); });
        if (params.abortSignal?.aborted) throw params.abortSignal.reason;
        return 'data:image/png;base64,' + verified.toString('base64');
      }));
    } catch (error) { throw normalizeMetaError(error); }
  }
}

function invalidImageOutput(): AIExecutionFailure {
  return new AIExecutionFailure({ code: 'provider_unavailable', category: 'invalid_response', statusCode: 502,
    retryable: false, message: 'Meta did not return the requested number of valid PNG images. Output may be missing or filtered.' });
}

async function boundedImageFetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (!response.body) return response;
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.length;
      if (bytes > 64_000_000) throw new Error('Meta image response exceeds GAIA limit');
      controller.enqueue(chunk);
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
