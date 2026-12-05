import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import { alibabaWorkspace } from '../../alibaba/AlibabaWorkspace.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { videoCreationFailure, videoProviderRequest } from '../VideoProviderRequest.js';

const model = 'happyhorse-1.1-t2v';
const task = z.object({ output: z.object({ task_id: z.string().regex(/^[\w-]+$/), task_status: z.string(),
  video_url: z.string().url().optional() }) });

@injectable()
export class HappyHorseVideoProvider implements VideoGenerationProvider {
  readonly id = 'alibaba';

  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher) {}

  getModels() {
    return alibabaWorkspace(this.config, 'videos') ? [{ id: 'alibaba/' + model, provider: 'Alibaba Cloud', providerModel: model,
      type: 'video' as const, displayName: 'HappyHorse 1.1 Text to Video' }] : [];
  }

  async generateVideo(input: GenerateVideoParams) {
    const workspace = alibabaWorkspace(this.config, 'videos');
    if (!workspace || input.model !== 'alibaba/' + model) throw new VideoGenerationFailure('video_model_unavailable', 503, 'HappyHorse is unavailable.');
    if (!input.prompt.trim() || input.input_reference || input.references || input.aspectRatio || input.resolution) {
      throw new VideoGenerationFailure('invalid_video_options', 400, 'HappyHorse accepts a text prompt.');
    }

    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline;
    const headers = { Authorization: 'Bearer ' + workspace.apiKey };

    const id = await videoProviderRequest(async () => {
      const response = await fetch(workspace.dashScopeURL + '/services/aigc/video-generation/video-synthesis', {
        method: 'POST', redirect: 'error', signal, headers: {
          ...headers,
          'X-DashScope-Async': 'enable',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ model, input: { prompt: input.prompt }, parameters: { resolution: '720P', duration: 5 } }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw videoCreationFailure(response.status);
      }

      return task.parse(await response.json()).output.task_id;
    }, signal, 'creation');

    return videoProviderRequest(async () => {
      while (true) {
        await delay(5000, undefined, { signal });
        const response = await fetch(workspace.dashScopeURL + '/tasks/' + id, { headers, signal, redirect: 'error' });
        if (!response.ok) {
          await response.body?.cancel();
          throw videoCreationFailure(response.status);
        }

        const result = task.parse(await response.json()).output;
        if (result.task_id !== id) throw new Error('Unexpected HappyHorse task identity.');
        if (['PENDING', 'RUNNING'].includes(result.task_status)) continue;
        if (result.task_status !== 'SUCCEEDED' || !result.video_url || new URL(result.video_url).protocol !== 'https:') {
          throw new VideoGenerationFailure('video_provider_failed', 502, 'HappyHorse did not return a completed video.');
        }

        const output = await this.media.fetch(
          result.video_url,
          { defaultMimeType: 'video/mp4', maximumBytes: 128 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal }
        );
        if (output.buffer.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Expected an MP4 video.');

        return output.buffer;
      }
    }, signal, 'completion');
  }
}
