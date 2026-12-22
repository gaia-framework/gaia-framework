import { mediaStage } from '../../../../../../shared/utils/diagnostics/MediaStages.js';
import { ImageSourceGenerationService } from '../../../../../application/services/media/ImageSourceGenerationService.js';
import type { ImageEditScope } from '../../../../../application/services/media/ImageEditingAppService.js';
import { inject, injectable } from "inversify";
import type { ResolvedImageContentItem } from "../../../../../domain/models/messages/Message.js";
import type { ImageGenerationProviderFactory } from "../../../../../domain/factories/images/ImageGenerationProviderFactory.js";
import type { MediaRepository } from "../../../../../domain/ports/repositories/media/MediaRepository.js";
import type { ContentMediaService } from "../../../../../domain/ports/services/media/ContentMediaService.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import type { GenerateImageParams } from "../../../../../domain/ports/services/index.js";
import CoreTypes from "../../../../di/types.js";
import { validateGenerationOutputOptions } from '../../../../../domain/services/media/ImageGenerationOptionsPolicy.js';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

@injectable()
export class ImageGenerationToolService {

  constructor(
    @inject(CoreTypes.ImageGenerationProviderFactory)
    private readonly imageGenerationServiceFactory: ImageGenerationProviderFactory,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(ImageSourceGenerationService) private readonly sourceGeneration?: ImageSourceGenerationService,
  ) {}

  async generateImage(params: GenerateImageParams, userId?: string, scope?: ImageEditScope): Promise<{ images: Array<{ type: "image"; mediaId: string }> }> {
    if (!userId) throw new Error("Image generation requires an authenticated user");
    try {
      params.abortSignal?.throwIfAborted();
      const selectedModel = params.model ?? this.imageGenerationServiceFactory.getDefaultModel();
      const provider = this.imageGenerationServiceFactory.getService(selectedModel);
      validateGenerationOutputOptions(params, provider.getModels()?.find(model => model.id === selectedModel)?.capabilities);
      if ((params.operation || params.sourceMediaId) && !scope) throw new Error('A saved image requires a scoped GAIA run.');
      if ((params.operation || params.sourceMediaId) && !this.sourceGeneration) throw new Error('Source image generation is unavailable.');
      const generated = await mediaStage('image', 'provider', () => this.sourceGeneration && (params.operation || params.sourceMediaId)
        ? this.sourceGeneration.generate(userId, params, scope)
        : provider.generateImages({ ...params, model: selectedModel }, userId), params.abortSignal);
      params.abortSignal?.throwIfAborted();
      const images = await mediaStage('image', 'save', async () => {
        const stored = await this.contentMediaService.storeContentMedia(
          generated.map(url => ({ type: "image", url }) satisfies ResolvedImageContentItem),
          { userId, scope: "tool-generated-images", origin: "generated", listed: true, abortSignal: params.abortSignal },
        );
        return Promise.all(stored.map(async item => {
          if (item.type !== "image") throw new Error("Generated image was not registered");
          await this.mediaRepository.updateGenerationDetails(item.mediaId, {
            prompt: params.prompt,
            generationModel: selectedModel,
          });
          return { type: "image" as const, mediaId: item.mediaId };
        }));
      }, params.abortSignal);
      return { images };
    } catch (error) {
      if (params.abortSignal?.aborted) throw new AIExecutionFailure({ code: 'operation_cancelled', category: 'cancelled',
        statusCode: 499, retryable: false, message: 'Image generation was cancelled. No automatic retry was performed.' });
      if (error instanceof AIExecutionFailure) throw error;
      this.loggerService.error("Image generation failed", { category: "image_generation_failed" });
      throw new Error("Failed to generate image", { cause: error });
    }
  }
}
