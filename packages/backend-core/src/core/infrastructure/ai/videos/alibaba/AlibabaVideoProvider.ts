import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import timers from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import { alibabaWorkspace } from '../../alibaba/AlibabaWorkspace.js';
import type {
  GenerateVideoParams,
  VideoGenerationProvider,
} from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import { ALIBABA_VIDEO_OUTPUT_BYTES, VideoGenerationFailure } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { videoCreationFailure, videoProviderRequest } from '../VideoProviderRequest.js';

import { wanModelCatalog, wanVideoRequest } from './WanVideoRequest.js';
import { wanVideoModels } from '../../../../domain/models/videos/WanVideoModels.js';

const model = 'happyhorse-1.1-t2v';
const happyHorseTimeoutMs = 10 * 60_000;
// Wan's queue time and render time both count against the deadline, including for 45-second clips.
const wanTimeoutMs = 60 * 60_000;
const task = z.object({
  output: z.object({
    task_id: z.string().regex(/^[\w-]+$/),
    task_status: z.string(),
    video_url: z.string().url().optional(),
  }),
});

@injectable()
export class AlibabaVideoProvider implements VideoGenerationProvider {
  readonly id = 'alibaba';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    return alibabaWorkspace(this.config, 'videos')
      ? [
          {
            id: 'alibaba/' + model,
            provider: 'Alibaba Cloud',
            providerModel: model,
            type: 'video' as const,
            displayName: 'HappyHorse 1.1 Text to Video',
          },
          ...wanModelCatalog(),
        ]
      : [];
  }

  async generateVideo(input: GenerateVideoParams) {
    const workspace = alibabaWorkspace(this.config, 'videos');
    const wan = wanVideoModels.has(input.model ?? '');
    if (!workspace || (!wan && input.model !== 'alibaba/' + model))
      throw new VideoGenerationFailure(
        'video_model_unavailable',
        503,
        'The selected Alibaba video model is unavailable.',
      );
    if (
      !wan &&
      (!input.prompt.trim() ||
        input.input_reference ||
        input.references ||
        input.aspectRatio ||
        input.resolution ||
        input.audio !== undefined ||
        input.duration !== undefined ||
        input.operation !== undefined)
    ) {
      throw new VideoGenerationFailure(
        'invalid_video_options',
        400,
        'HappyHorse accepts a text prompt.',
      );
    }

    const payload = wan
      ? wanVideoRequest(input, input.model!)
      : { model, input: { prompt: input.prompt }, parameters: { resolution: '720P', duration: 5 } };
    const deadline = AbortSignal.timeout(wan ? wanTimeoutMs : happyHorseTimeoutMs);
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline;
    const headers = { Authorization: 'Bearer ' + workspace.apiKey };

    const id = await videoProviderRequest(
      async () => {
        const response = await fetch(
          workspace.dashScopeURL + '/services/aigc/video-generation/video-synthesis',
          {
            method: 'POST',
            redirect: 'error',
            signal,
            headers: {
              ...headers,
              'X-DashScope-Async': 'enable',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          throw videoCreationFailure(response.status);
        }

        return task.parse(await response.json()).output.task_id;
      },
      signal,
      'creation',
    );

    return videoProviderRequest(
      async () => {
        let retries = 0;
        while (true) {
          await timers.setTimeout(wan ? 15_000 : 5_000, undefined, { signal });
          let response: Response;
          try {
            response = await fetch(workspace.dashScopeURL + '/tasks/' + id, {
              headers,
              signal,
              redirect: 'error',
            });
          } catch (error) {
            // A failed status lookup can be retried on the same task, including after a dropped connection.
            if (signal.aborted || !(error instanceof TypeError) || retries >= 3) throw error;
            retries++;
            continue;
          }
          if ((response.status === 429 || response.status >= 500) && retries < 3) {
            await response.body?.cancel();
            retries++;
            continue;
          }
          retries = 0;
          if (!response.ok) {
            await response.body?.cancel();
            throw videoCreationFailure(response.status);
          }

          const result = task.parse(await response.json()).output;
          if (result.task_id !== id) throw new Error('Unexpected Alibaba task identity.');
          if (['PENDING', 'RUNNING'].includes(result.task_status)) continue;
          if (
            result.task_status !== 'SUCCEEDED' ||
            !result.video_url ||
            new URL(result.video_url).protocol !== 'https:'
          ) {
            throw new VideoGenerationFailure(
              'video_provider_failed',
              502,
              'Alibaba did not return a completed video.',
            );
          }

          const videoSource = result.video_url;
          const output = await mediaStage('video', 'download', () => this.media.fetch(videoSource, {
            defaultMimeType: 'video/mp4',
            maximumBytes: ALIBABA_VIDEO_OUTPUT_BYTES,
            timeoutMs: 60_000,
            abortSignal: signal,
          }));
          if (output.buffer.toString('ascii', 4, 8) !== 'ftyp')
            throw new Error('Expected an MP4 video.');

          return output.buffer;
        }
      },
      signal,
      'completion',
    );
  }
}
