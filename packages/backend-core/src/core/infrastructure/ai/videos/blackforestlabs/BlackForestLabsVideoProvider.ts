import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import {
  FLUX_VIDEO_MODEL, FLUX_VIDEO_MAX_REFERENCES, FLUX_VIDEO_DURATION,
  fluxVideoRatios, fluxVideoResolutions, fluxVideoRenderModes, fluxVideoOutputByteLimit, VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { VideoGenerationModelInfo } from '../../../../domain/models/videos/VideoGenerationModelInfo.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import CoreTypes from '../../../di/types.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import { createFluxVideoRequest } from './FluxVideoRequest.js';
import { submitFluxVideo, waitForFluxVideo } from './FluxVideoTasks.js';

@injectable()
export class BlackForestLabsVideoProvider implements VideoGenerationProvider {
  readonly id = 'blackforestlabs';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  private get apiKey() {
    return this.config.getOptionalBoolean('ai.videos.providers.blackforestlabs.enabled')
      ? this.config.getOptionalString('ai.videos.providers.blackforestlabs.apiKey')?.trim()
      : undefined;
  }

  getModels(): VideoGenerationModelInfo[] {
    if (!this.apiKey) return [];
    return [{
      id: FLUX_VIDEO_MODEL, providerModel: 'flux-3.1-video', provider: 'Black Forest Labs',
      displayName: 'FLUX 3.1 Video', type: 'video',
      capabilities: {
        textToVideo: true, imageToVideo: true, referenceImages: true, firstLastFrames: false,
        startFrameOnly: true, videoEditing: true, videoExtension: false,
        aspectRatios: [...fluxVideoRatios], resolutions: Object.keys(fluxVideoResolutions),
        maxReferences: FLUX_VIDEO_MAX_REFERENCES,
        referenceLimits: {
          maxImages: FLUX_VIDEO_MAX_REFERENCES, maxVideos: FLUX_VIDEO_MAX_REFERENCES,
          maxAudio: FLUX_VIDEO_MAX_REFERENCES, maxClipSeconds: 20, standaloneLastFrame: false, clipLimitPerReference: true,
        },
        durationControl: true, automaticDuration: true,
        durationSeconds: { textToVideo: FLUX_VIDEO_DURATION, imageToVideo: FLUX_VIDEO_DURATION },
        renderModes: [...fluxVideoRenderModes],
      },
    }];
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const key = this.apiKey;
    if (!key || (input.model && input.model !== FLUX_VIDEO_MODEL)) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'FLUX 3.1 Video is unavailable.');
    }

    const deadline = AbortSignal.timeout(30 * 60_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    const body = createFluxVideoRequest(input);
    const task = await videoProviderRequest(() => submitFluxVideo(body, key, signal), signal, 'creation');
    return videoProviderRequest(async () => {
      const url = await waitForFluxVideo(task, key, signal);
      const { buffer } = await mediaStage('video', 'download', () => this.media.fetch(url, {
        defaultMimeType: 'video/mp4',
        maximumBytes: fluxVideoOutputByteLimit(input.resolution),
        timeoutMs: 60_000,
        abortSignal: signal,
      }));
      if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Black Forest Labs returned an invalid MP4.');
      }
      signal.throwIfAborted();
      return buffer;
    }, signal, 'completion');
  }
}
