import { mediaStage } from '../../../../../../shared/utils/diagnostics/MediaStages.js';
import { inject, multiInject } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { VideoGenerationProvider } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import { collectProviderModels } from '../../../../../domain/services/models/ProviderCatalog.js';
import { VideoGenerationProviderRegistryImpl } from '../../../videos/VideoGenerationProviderRegistryImpl.js';
import { SAND_MAGI_VIDEO_MODEL } from '../../../../../domain/models/videos/SandVideoModel.js';
import { META_VIDEO_MODEL } from '../../../../../domain/models/videos/MetaVideoModels.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import type { ContentMediaService } from '../../../../../domain/ports/services/media/ContentMediaService.js';
import type { MediaRepository } from '../../../../../domain/ports/repositories/media/MediaRepository.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { VideoGenerationRequestService } from '../../../../../application/services/media/VideoGenerationRequestService.js';
import {
  generatedVideoStorageLimit,
  normalizeVideoModel,
  OMNI_VIDEO_MODEL,
  VERTEX_OMNI_VIDEO_MODEL,
  supportsSavedVideoReferences,
  throwIfVideoAborted,
  type VideoGenerationOptions,
  VideoGenerationFailure,
  videoReferenceKey,
} from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';

export class VideoGenerationToolService {
  private readonly videoServiceRegistry: VideoGenerationProviderRegistryImpl;

  constructor(
    @multiInject(CoreTypes.VideoGenerationProvider)
    private readonly videoGenerationServices: VideoGenerationProvider[],
    @inject(CoreTypes.ContentMediaService)
    private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.VideoGenerationRequestService)
    private readonly requests: VideoGenerationRequestService,
  ) {
    this.videoServiceRegistry = new VideoGenerationProviderRegistryImpl(
      this.videoGenerationServices,
      this.loggerService,
    );
  }

  async generateVideo(
    params: VideoGenerationOptions & {
      prompt: string;
      model?: string;
      input_reference?: any;
      _context?: any;
    },
    userId?: string,
    context?: ToolExecutionContext,
  ): Promise<{ videos: Array<{ type: 'video'; mediaId: string }> }> {
    this.validateInput(params.prompt, userId);
    const owner = userId!;
    const { prompt, input_reference, _context } = params;
    const finalInputReference = input_reference || (context?.triggerImageIds?.length === 0 ? undefined : _context?.imageData);

    let generated = false;
    let signal: AbortSignal | undefined;
    try {
      const { service, selectedModel } = await this.selectModel(params.model);
      const usesSavedReferences = supportsSavedVideoReferences(selectedModel);
      const options = this.resolveToolReferences(params, selectedModel, context, _context?.imageData);
      this.checkSelectedRanges(options, context);
      const prepared = await this.requests.prepare(prompt, selectedModel, options, {
        userId: owner,
        abortSignal: context?.abortSignal,
      });
      signal = prepared.abortSignal;

      const bytes = await mediaStage('video', 'provider', () => service.generateVideo({
        ...prepared,
        input_reference: usesSavedReferences ? input_reference : finalInputReference,
      }), signal);

      generated = true;
      throwIfVideoAborted(signal, true);
      const mediaId = await mediaStage('video', 'save', () =>
        this.storeVideo(bytes, prompt, selectedModel, owner, prepared.resolution, signal, context), signal);
      return { videos: [{ type: 'video', mediaId }] };
    } catch (error) {
      throw this.generationFailure(error, generated, signal);
    }
  }

  private checkSelectedRanges(options: VideoGenerationOptions, context?: ToolExecutionContext): void {
    const restricted = context?.rangeRestrictedMediaIds;
    if (!restricted?.length || !Array.isArray(options.references)) return;

    const restrictedKeys = new Set(restricted.map(videoReferenceKey));
    if (options.references.some(ref => typeof ref?.mediaId === 'string' && restrictedKeys.has(videoReferenceKey(ref.mediaId)))) {
      throw new VideoGenerationFailure('video_reference_unavailable', 400,
        'Attach the complete recording without a selected range to use it as a video reference.');
    }
  }

  private resolveToolReferences(
    options: VideoGenerationOptions,
    model: string,
    context: ToolExecutionContext | undefined,
    adapterImage: unknown,
  ): VideoGenerationOptions {
    if (!supportsSavedVideoReferences(model)) return options;
    const imageIds = context?.triggerImageIds;

    if (options.references !== undefined) {
      if (model !== META_VIDEO_MODEL || !Array.isArray(options.references)) return options;
      const attachments = new Map([
        ['image', imageIds], ['audio', context?.triggerAudioIds], ['video', context?.triggerVideoIds],
      ]);
      const references = options.references.map(ref => {
        const match = /^attached:(image|audio|video):([1-9]\d*)$/.exec(ref?.mediaId);
        if (!match) return ref;
        const mediaId = attachments.get(match[1])?.[Number(match[2]) - 1];
        if (!mediaId) {
          throw new VideoGenerationFailure('video_reference_unavailable', 400,
            'Attach the requested file to this message without a selected range.');
        }
        return { ...ref, mediaId };
      });
      return { ...options, references };
    }
    if (model === META_VIDEO_MODEL && imageIds?.length) {
      return { ...options, references: imageIds.map(mediaId => ({ mediaId, role: 'reference' })) };
    }

    if (imageIds?.length === 1) {
      const role = model === SAND_MAGI_VIDEO_MODEL ? 'reference' : 'firstFrame';
      return { ...options, references: [{ mediaId: imageIds[0], role }] };
    }
    if (imageIds?.length || (imageIds === undefined && adapterImage)) {
      throw new VideoGenerationFailure('video_reference_unavailable', 400,
        'Select one saved image to animate, or supply the saved image IDs and roles in references.');
    }
    return options;
  }

  private async selectModel(requestedModel?: string) {
    if (requestedModel === undefined) {
      const service = this.videoServiceRegistry.getDefaultProvider();
      return { service, selectedModel: service.id === 'vertex' ? VERTEX_OMNI_VIDEO_MODEL : OMNI_VIDEO_MODEL };
    }
    const selectedModel = normalizeVideoModel(requestedModel);
    const service = await this.videoServiceRegistry.getProviderForModel(selectedModel);
    return { service, selectedModel };
  }

  private validateInput(prompt: string, userId?: string): void {
    if (!userId) {
      throw new ToolExecutionFailure(
        'video_auth_required',
        false,
        'not_executed',
        'Video generation requires an authenticated user.',
      );
    }
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32_000) {
      throw new ToolExecutionFailure(
        'invalid_video_options',
        false,
        'not_executed',
        'Invalid video generation options.',
      );
    }
  }

  private async storeVideo(
    bytes: Uint8Array,
    prompt: string,
    selectedModel: string,
    userId: string,
    resolution: VideoGenerationOptions['resolution'],
    signal?: AbortSignal,
    context?: ToolExecutionContext,
  ): Promise<string> {
    const [stored] = await this.contentMediaService.storeContentMedia(
      [{ type: 'video', url: bytes }],
      {
        userId,
        conversationId: context?.conversation?.id,
        runId: context?.runId,
        scope: 'tool-generated-video',
        origin: 'generated',
        maximumGeneratedVideoBytes: generatedVideoStorageLimit(selectedModel, resolution),
        listed: true,
        required: true,
        abortSignal: signal,
      },
    );
    if (stored?.type !== 'video') {
      throw new Error('Generated video was not registered');
    }
    await this.mediaRepository.updateGenerationDetails(stored.mediaId, {
      prompt,
      generationModel: selectedModel,
    });
    return stored.mediaId;
  }

  private generationFailure(error: unknown, generated: boolean, signal?: AbortSignal): Error {
    if (generated) {
      let code = 'video_persistence_failed';
      if (signal?.aborted) {
        code = signal.reason?.name === 'TimeoutError' ? 'video_timeout' : 'video_cancelled';
      }
      return new ToolExecutionFailure(
        code,
        false,
        'unknown',
        'Video generation completed but saving or delivery failed; do not repeat generation automatically.',
      );
    }
    if (error instanceof VideoGenerationFailure) {
      return new ToolExecutionFailure(
        error.code,
        false,
        error.uncertain ? 'unknown' : 'not_executed',
        error.message,
      );
    }
    this.loggerService.error('Video generation failed', {
      category: 'video_generation_failed',
    });
    return new Error('Failed to generate video', {
      cause: error,
    });
  }

  async getModels(): Promise<string> {
    const models = collectProviderModels(this.videoGenerationServices, provider => provider.getModels(), this.loggerService);
    return Array.from(new Set(models.map(model => model.id))).join(', ');
  }
}
