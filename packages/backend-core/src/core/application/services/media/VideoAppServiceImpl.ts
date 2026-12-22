import { observeMediaCost } from '../../../../shared/utils/diagnostics/CostObservations.js';
import type { ConfigService } from '@gaia-framework/config';
import { mediaStage } from '../../../../shared/utils/diagnostics/MediaStages.js';
import { inject, injectable, optional } from 'inversify';
import type { ResolvedVideoContentItem } from '../../../domain/models/messages/Message.js';
import type { MediaRepository } from '../../../domain/ports/repositories/media/MediaRepository.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';
import type { LoggerService } from '../../../domain/ports/services/LoggerService.js';
import type { VideoService } from '../../../domain/services/media/VideoService.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { MediaMapper } from '../../mappers/media/MediaMapper.js';
import type { MediaDeliveryService } from './MediaDeliveryService.js';
import type { VideoAppService, VideoGenerationResult } from './VideoAppService.js';
import { VideoGenerationRequestService } from './VideoGenerationRequestService.js';
import {
  generatedVideoStorageLimit,
  normalizeVideoModel,
  throwIfVideoAborted,
  VideoGenerationFailure,
  type VideoGenerationOptions,
} from '../../../domain/models/videos/VideoGenerationRequest.js';

@injectable()
export class VideoAppServiceImpl implements VideoAppService {
  constructor(
    @inject(CoreTypes.VideoService) private readonly videoService: VideoService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ContentMediaService)
    private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.MediaDeliveryService)
    private readonly mediaDeliveryService: MediaDeliveryService,
    @inject(CoreTypes.VideoGenerationRequestService)
    @optional()
    private readonly requests?: VideoGenerationRequestService,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  async generateVideo(
    userId: string,
    prompt: string,
    model?: string,
    options: VideoGenerationOptions = {},
    signal?: AbortSignal,
  ): Promise<VideoGenerationResult> {
    this.loggerService.info('Generating video');
    const selectedModel = normalizeVideoModel(model ?? this.videoService.getDefaultModel());
    if (!this.requests && Object.keys(options).length) {
      throw new Error('Video request preparation is unavailable');
    }
    const prepared = await this.requests?.prepare(prompt, selectedModel, options, {
      userId,
      abortSignal: signal,
    });
    signal = prepared?.abortSignal ?? signal;
    throwIfVideoAborted(signal);
    const generated = await mediaStage('video', 'provider', () => this.videoService.generateVideo(
      prompt,
      selectedModel,
      prepared ?? { userId, abortSignal: signal },
    ), signal);
    observeMediaCost(this.config, 'video', selectedModel);
    try {
      return await this.persistGeneratedVideo(userId, prompt, selectedModel, generated, signal, options.resolution);
    } catch {
      throwIfVideoAborted(signal, true);
      throw new VideoGenerationFailure(
        'video_persistence_failed',
        502,
        'Video generation completed but saving or delivery failed; do not repeat generation automatically.',
        true,
      );
    }
  }

  private async persistGeneratedVideo(
    userId: string,
    prompt: string,
    selectedModel: string,
    generated: Uint8Array,
    signal?: AbortSignal,
    resolution?: VideoGenerationOptions['resolution'],
  ): Promise<VideoGenerationResult> {
    throwIfVideoAborted(signal, true);
    const updated = await mediaStage('video', 'save', async () => {
      const [stored] = await this.contentMediaService.storeContentMedia(
        [{ type: 'video', url: generated } satisfies ResolvedVideoContentItem],
        {
          userId, scope: 'generated-videos', origin: 'generated', listed: true, abortSignal: signal,
          maximumGeneratedVideoBytes: generatedVideoStorageLimit(selectedModel, resolution),
        },
      );
      if (stored?.type !== 'video') throw new Error('Generated video was not stored as video media');
      return this.mediaRepository.updateGenerationDetails(stored.mediaId, { prompt, generationModel: selectedModel });
    }, signal);
    const dto = await mediaStage('video', 'delivery', async () =>
      MediaMapper.toDto(updated, await this.mediaDeliveryService.createDeliveryUrl(updated)));
    return { urls: [dto.signedUrl], media: [dto] };
  }
}
