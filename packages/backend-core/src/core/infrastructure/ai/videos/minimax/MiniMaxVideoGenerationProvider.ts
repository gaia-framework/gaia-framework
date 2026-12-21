import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { inlineReferenceBytes } from '../../../../domain/models/videos/VideoGenerationRequest.js';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../di/types.js';
import {
  miniMaxH3VideoModels,
  throwIfVideoAborted,
  validateVideoOptions,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type {
  GenerateVideoParams,
  VideoGenerationProvider,
} from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import {
  miniMaxConnection,
  miniMaxJson,
  miniMaxReferenceData,
  MiniMaxResponseError,
  type MiniMaxConnection,
} from '../../minimax/MiniMaxVisualApi.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';

const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const createdTask = z.object({ task_id: taskId });
const taskResult = z.object({
  task: z.object({
    id: taskId,
    status: z.enum(['queued', 'running', 'succeeded', 'cancelled', 'failed']),
    content: z.object({ url: z.url({ protocol: /^https$/ }).optional() }).nullish(),
  }),
});
const roles = {
  reference: 'reference_image',
  firstFrame: 'first_frame',
  lastFrame: 'last_frame',
} as const;

async function taskBody(input: GenerateVideoParams, model: string) {
  validateVideoOptions(model, input);

  if (!input.prompt?.trim() || input.prompt.length > 7000 || input.input_reference !== undefined) {
    throw new VideoGenerationFailure(
      'invalid_video_options',
      400,
      'MiniMax H3 requires a text prompt up to 7000 characters and saved GAIA image references.',
    );
  }

  const references = input.references ?? [];
  if (references.reduce((bytes, ref) => bytes + inlineReferenceBytes(ref).byteLength, 0) > 20 * 1024 ** 2) {
    throw new VideoGenerationFailure(
      'video_reference_limit',
      413,
      'MiniMax video references exceed the 20 MiB limit.',
    );
  }

  const images = await Promise.all(
    references.map(async ref => {
      try {
        const url = await miniMaxReferenceData(inlineReferenceBytes(ref), ref.mimeType, {
          minEdge: 256,
          maxEdge: 5760,
          maxAspectRatio: 2.5,
        });
        return { type: 'image_url', role: roles[ref.role], image_url: { url } };
      } catch {
        throw new VideoGenerationFailure(
          'invalid_video_options',
          400,
          'Use PNG, JPEG or WebP images with 256–5760 px edges and an aspect ratio up to 2.5:1.',
        );
      }
    }),
  );

  return {
    model: model.slice('minimax/'.length),
    content: [{ type: 'text', text: input.prompt }, ...images],
    resolution: '768P',
    duration: 4,
    ratio: input.aspectRatio ?? (references.length ? 'adaptive' : '16:9'),
  };
}

@injectable()
export class MiniMaxVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'minimax';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!miniMaxConnection(this.config, 'videos')) return [];

    return miniMaxH3VideoModels.map(id => ({
      id,
      providerModel: id.slice('minimax/'.length),
      provider: 'MiniMax',
      displayName: id.slice('minimax/'.length),
      type: 'video' as const,
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: true,
        firstLastFrames: true,
        aspectRatios: ['16:9', '9:16'],
        // The wire contract has no selectable 768p value. Every H3 request uses native 768P.
        resolutions: [],
        maxReferences: 4,
        videoEditing: false,
        videoExtension: false,
        durationControl: false,
      },
    }));
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const connection = miniMaxConnection(this.config, 'videos');
    const model = input.model ?? miniMaxH3VideoModels[0];
    if (!connection || !miniMaxH3VideoModels.some(id => id === model)) {
      throw new VideoGenerationFailure(
        'video_model_unavailable',
        503,
        'The requested MiniMax video model is unavailable.',
      );
    }

    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, deadline]) : deadline;
    throwIfVideoAborted(signal);

    const body = await taskBody(input, model);
    const id = await videoProviderRequest(
      async () => {
        try {
          return createdTask.parse(
            await miniMaxJson(connection, 'v2/video_generation', signal, body),
          ).task_id;
        } catch (error) {
          if (error instanceof MiniMaxResponseError && error.status < 500) {
            throw new VideoGenerationFailure(
              'video_provider_rejected',
              error.status,
              error.message,
            );
          }
          throw error;
        }
      },
      signal,
      'creation',
    );

    return videoProviderRequest(
      () => this.fetchResult(connection, id, signal),
      signal,
      'completion',
    );
  }

  private async fetchResult(
    connection: MiniMaxConnection,
    id: string,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    while (true) {
      const raw = await miniMaxJson(connection, `v2/query/video_generation/${id}`, signal);
      const { task } = taskResult.parse(raw);
      if (task.id !== id) throw new Error('Unexpected MiniMax video task ID.');

      if (task.status === 'queued' || task.status === 'running') {
        await delay(5000, undefined, { signal });
        continue;
      }

      if (task.status !== 'succeeded' || !task.content?.url) {
        throw new VideoGenerationFailure(
          'video_provider_failed',
          502,
          'MiniMax did not complete the video.',
        );
      }

      const videoSource = task.content.url;
      const result = await mediaStage('video', 'download', () => this.media.fetch(videoSource, {
        defaultMimeType: 'video/mp4',
        maximumBytes: 128 * 1024 ** 2,
        timeoutMs: 60_000,
        abortSignal: signal,
      }));
      if (result.buffer.length < 12 || result.buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('MiniMax returned an invalid video file.');
      }
      signal.throwIfAborted();
      return result.buffer;
    }
  }
}
