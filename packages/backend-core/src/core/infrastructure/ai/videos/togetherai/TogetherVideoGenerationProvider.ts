import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { VideoGenerationModelInfo } from '../../../../domain/models/videos/VideoGenerationModelInfo.js';
import { validateVideoOptions, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { videoCreationFailure, videoProviderRequest } from '../VideoProviderRequest.js';

const endpoint = 'https://api.together.ai/v2/videos';
const model: VideoGenerationModelInfo = {
  id: 'togetherai/ByteDance/Seedance-1.0-lite', providerModel: 'ByteDance/Seedance-1.0-lite',
  displayName: 'Seedance 1.0 Lite (Together AI)', provider: 'Together AI', type: 'video',
};
const job = z.object({
  id: z.string().min(1),
  status: z.enum(['queued', 'in_progress', 'completed', 'failed', 'cancelled']),
  outputs: z.object({ video_url: z.string() }).nullish(),
});
const maxVideoBytes = 64 * 1024 * 1024;

@injectable()
export class TogetherVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'togetherai';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  private get key() {
    return this.config.getOptionalBoolean('ai.videos.providers.togetherai.enabled')
      ? this.config.getOptionalString('ai.videos.providers.togetherai.apiKey')?.trim() : undefined;
  }

  getModels() {
    return this.key ? [model] : [];
  }

  async generateVideo(params: GenerateVideoParams): Promise<Uint8Array> {
    const key = this.key;
    if (!key) throw new VideoGenerationFailure('video_provider_disabled', 503, 'Together AI video is disabled.');

    const selected = params.model ?? model.id;
    if (selected !== model.id) throw new VideoGenerationFailure('video_model_unavailable', 400, 'The selected video model is unavailable.');

    validateVideoOptions(selected, params);
    if (params.input_reference !== undefined) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'This Together AI video model accepts a text prompt only.');
    }

    const deadline = AbortSignal.timeout(600_000);
    const signal = params.abortSignal ? AbortSignal.any([deadline, params.abortSignal]) : deadline;
    const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };

    let result = await videoProviderRequest(() => this.request(endpoint, {
      method: 'POST', headers, signal,
      body: JSON.stringify({ model: model.providerModel, prompt: params.prompt, width: 864, height: 480, seconds: '5' }),
    }), signal, 'creation');

    return videoProviderRequest(async () => {
      const poll = endpoint + '/' + encodeURIComponent(result.id);

      while (result.status === 'queued' || result.status === 'in_progress') {
        await wait(5000, undefined, { signal });
        result = await this.request(poll, { headers, signal });
      }

      if (result.status !== 'completed' || !result.outputs?.video_url) {
        throw new VideoGenerationFailure('video_provider_failed', 502, 'Together AI did not complete the video job.');
      }

      const videoSource = result.outputs.video_url;
      return mediaStage('video', 'download', () => this.download(videoSource, signal));
    }, signal, 'completion');
  }

  private async request(url: string, init: RequestInit) {
    const response = await fetch(url, { ...init, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw videoCreationFailure(response.status);
    }

    return job.parse(await response.json());
  }

  private async download(source: string, signal: AbortSignal): Promise<Uint8Array> {
    const url = URL.parse(source);
    const failure = () => new VideoGenerationFailure('video_delivery_failed', 502, 'The Together AI video could not be downloaded.');
    if (url?.origin !== 'https://api.together.ai' || url.username || url.password || !url.pathname.startsWith('/shrt/')) {
      throw failure();
    }

    // The hosted short link is signed. Never forward the provider key to the download.
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('video/mp4')
      || Number(response.headers.get('Content-Length')) > maxVideoBytes) {
      await response.body?.cancel();
      throw failure();
    }

    let size = 0;
    const chunks: Uint8Array[] = [];

    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxVideoBytes) throw failure();

      chunks.push(chunk);
    }

    const video = Buffer.concat(chunks, size);
    if (video.toString('ascii', 4, 8) !== 'ftyp') throw failure();

    return video;
  }
}
