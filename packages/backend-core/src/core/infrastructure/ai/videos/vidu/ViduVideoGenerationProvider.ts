import { mediaStage } from '../../../../../shared/utils/diagnostics/MediaStages.js';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import { readWithRetry, submitViduTask, viduConnection, ViduRequestError, waitForViduResult } from '../../vidu/ViduTasks.js';
import {
  isViduVideoModel,
  viduVideoModels,
  viduDurationRange,
  VideoGenerationFailure,
} from '../../../../domain/models/videos/VideoGenerationRequest.js';
import type { GenerateVideoParams, VideoGenerationProvider } from '../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import type { RemoteMediaFetcher } from '../../../../domain/ports/services/media/RemoteMediaFetcher.js';
import CoreTypes from '../../../di/types.js';
import { videoProviderRequest } from '../VideoProviderRequest.js';
import { createViduRequest } from './ViduVideoRequest.js';

const displayNames = {
  'vidu/viduq3-pro': 'Vidu Q3 Pro',
  'vidu/viduq3-turbo': 'Vidu Q3 Turbo',
  'vidu/viduq4-preview': 'Vidu Q4 Preview',
} as const;
@injectable()
export class ViduVideoGenerationProvider implements VideoGenerationProvider {
  readonly id = 'vidu';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.RemoteMediaFetcher) private readonly media: RemoteMediaFetcher,
  ) {}

  getModels() {
    if (!viduConnection(this.config, 'videos')) return [];

    return viduVideoModels.map(id => ({
      id,
      provider: 'Vidu',
      providerModel: id.slice('vidu/'.length),
      displayName: displayNames[id],
      type: 'video' as const,
      capabilities: {
        textToVideo: true,
        imageToVideo: true,
        referenceImages: id === 'vidu/viduq4-preview',
        firstLastFrames: id === 'vidu/viduq4-preview',
        aspectRatios: ['16:9', '9:16'],
        resolutions: ['720p'],
        maxReferences: id === 'vidu/viduq4-preview' ? 4 : 1,
        videoEditing: false,
        videoExtension: false,
        durationControl: true,
        durationSeconds: {
          textToVideo: viduDurationRange(id, 'textToVideo'),
          imageToVideo: viduDurationRange(id, 'imageToVideo'),
        },
      },
    }));
  }

  async generateVideo(input: GenerateVideoParams): Promise<Uint8Array> {
    const connection = viduConnection(this.config, 'videos');
    const model = input.model ?? viduVideoModels[0];

    if (!connection || !isViduVideoModel(model)) {
      throw new VideoGenerationFailure('video_model_unavailable', 503, 'The requested Vidu model is unavailable.');
    }

    const deadline = AbortSignal.timeout(600_000);
    const signal = input.abortSignal ? AbortSignal.any([deadline, input.abortSignal]) : deadline;
    const { route, body } = await createViduRequest(model, input);

    const id = await videoProviderRequest(async () => {
      try {
        return await submitViduTask(connection, route, body, signal);
      } catch (error) {
        if (error instanceof ViduRequestError && error.status === 402) {
          throw new VideoGenerationFailure('video_provider_rejected', 402, 'Vidu reported insufficient credits for this request.');
        }
        throw error;
      }
    }, signal, 'creation');

    return videoProviderRequest(async () => {
      const url = await waitForViduResult(connection, id, signal);
      const { buffer } = await mediaStage('video', 'download', () => readWithRetry(() => this.media.fetch(url, {
        defaultMimeType: 'video/mp4', maximumBytes: 128 * 1024 ** 2, timeoutMs: 60_000, abortSignal: signal,
      }), signal));

      if (buffer.length < 12 || buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw new Error('Vidu returned an invalid MP4.');
      }

      signal.throwIfAborted();
      return buffer;
    }, signal, 'completion');
  }
}
