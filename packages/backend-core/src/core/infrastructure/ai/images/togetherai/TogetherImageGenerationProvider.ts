import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import sharp from 'sharp';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import type { GenerateImageParams, ImageGenerationProvider } from '../../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageGenerationModelInfo } from '../../../../domain/models/images/ImageGenerationModelInfo.js';
import { createAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

const endpoint = 'https://api.together.ai/v1/images/generations';
const dev = 'black-forest-labs/FLUX.2-dev';
const kontext = 'black-forest-labs/FLUX.1-kontext-pro';
const devSizes = ['512x512', '1024x1024', '1536x1024', '1024x1536'];
const kontextRatios = new Map([['1024x1024', '1:1'], ['1536x1024', '3:2'], ['1024x1536', '2:3']]);
const models: ImageGenerationModelInfo[] = [
  { id: 'togetherai/' + dev, providerModel: dev, displayName: 'FLUX.2 Dev (Together AI)',
    provider: 'Together AI', type: 'image', capabilities: { sizes: devSizes, maxOutputImages: 1 } },
  { id: 'togetherai/' + kontext, providerModel: kontext, displayName: 'FLUX.1 Kontext Pro (Together AI)',
    provider: 'Together AI', type: 'image', capabilities: { sizes: [...kontextRatios.keys()], maxOutputImages: 1 } },
];
const output = z.object({ data: z.tuple([z.object({ b64_json: z.base64().max(24_000_000) })]) });

@injectable()
export class TogetherImageGenerationProvider implements ImageGenerationProvider {
  readonly id = 'togetherai';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get key() {
    return this.config.getOptionalBoolean('ai.images.providers.togetherai.enabled')
      ? this.config.getOptionalString('ai.images.providers.togetherai.apiKey')?.trim() : undefined;
  }

  getModels() {
    return this.key ? models : [];
  }

  async generateImages(params: GenerateImageParams): Promise<string[]> {
    const key = this.key;
    if (!key) throw createAIExecutionFailure('provider_unavailable');

    const selected = params.model ?? models[0].id;
    const model = models.find(entry => entry.id === selected || entry.providerModel === selected);
    const size = !params.size || params.size === 'auto' ? '1024x1024' : params.size;
    if (!model?.capabilities?.sizes?.includes(size) || !params.prompt.trim() || (params.numberOfImages ?? 1) !== 1) {
      throw createAIExecutionFailure('provider_request_rejected');
    }

    const [width, height] = size.split('x').map(Number);
    const dimensions = model.providerModel === kontext ? { aspect_ratio: kontextRatios.get(size) } : { width, height };
    const timeout = AbortSignal.timeout(120_000);
    const signal = params.abortSignal ? AbortSignal.any([timeout, params.abortSignal]) : timeout;

    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.providerModel, prompt: params.prompt, ...dimensions, n: 1, response_format: 'base64' }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if (response.status === 403) throw createAIExecutionFailure('provider_access_denied');
      if (response.status === 429) throw createAIExecutionFailure('provider_rate_limited');

      throw createAIExecutionFailure(response.status >= 500 ? 'provider_unavailable' : 'provider_request_rejected');
    }

    const decoder = new TextDecoder();
    let bytes = 0;
    let body = '';

    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 25_000_000) throw createAIExecutionFailure('provider_unavailable');

      body += decoder.decode(chunk, { stream: true });
    }

    body += decoder.decode();

    try {
      const data = output.parse(JSON.parse(body)).data[0].b64_json;

      const png = await sharp(Buffer.from(data, 'base64'), { limitInputPixels: 16_777_216 }).png().toBuffer();
      signal.throwIfAborted();

      return ['data:image/png;base64,' + png.toString('base64')];
    } catch {
      signal.throwIfAborted();
      throw createAIExecutionFailure('provider_unavailable');
    }
  }
}
