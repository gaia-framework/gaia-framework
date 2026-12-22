import { observeMediaCost } from '../../../../shared/utils/diagnostics/CostObservations.js';
import type { ConfigService } from '@gaia-framework/config';
import { mediaStage } from '../../../../shared/utils/diagnostics/MediaStages.js';
import { ImageSourceGenerationService } from './ImageSourceGenerationService.js';
import type { ImageGenerationWorkflow } from '../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageOutputOptions } from "../../../domain/models/images/ImageOutputOptions.js";
import { inject, injectable, optional } from "inversify";
import type { ResolvedImageContentItem } from "../../../domain/models/messages/Message.js";
import type { MediaRepository } from "../../../domain/ports/repositories/media/MediaRepository.js";
import type { ContentMediaService } from "../../../domain/ports/services/media/ContentMediaService.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { ImageService } from "../../../domain/services/media/ImageService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { MediaMapper } from "../../mappers/media/MediaMapper.js";
import type { ImageAppService, ImageGenerationResult } from "./ImageAppService.js";
import type { MediaDeliveryService } from "./MediaDeliveryService.js";

@injectable()
export class ImageAppServiceImpl implements ImageAppService {
  constructor(
    @inject(CoreTypes.ImageService) private readonly imageService: ImageService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.MediaRepository) private readonly mediaRepository: MediaRepository,
    @inject(CoreTypes.MediaDeliveryService) private readonly mediaDeliveryService: MediaDeliveryService,
    @inject(ImageSourceGenerationService) private readonly sourceGeneration?: ImageSourceGenerationService,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {}

  async generateImages(
    userId: string,
    prompt: string,
    model?: string,
    numberOfImages?: number,
    options?: ImageGenerationWorkflow & ImageOutputOptions & { size?: string; abortSignal?: AbortSignal },
  ): Promise<ImageGenerationResult> {
    this.loggerService.info("Generating images", { requestedCount: numberOfImages ?? 1 });
    if ((options?.operation || options?.sourceMediaId) && !this.sourceGeneration) throw new Error('Source image generation is unavailable.');
    const generated = await mediaStage('image', 'provider', () => this.sourceGeneration && (options?.operation || options?.sourceMediaId)
      ? this.sourceGeneration.generate(userId, { ...options, prompt, model, numberOfImages })
      : this.imageService.generateImages(prompt, model, numberOfImages, options, userId), options?.abortSignal);
    observeMediaCost(this.config, 'image', () => model || this.imageService.getDefaultModel());
    options?.abortSignal?.throwIfAborted();
    const saved = await mediaStage('image', 'save', async () => {
      const stored = await this.contentMediaService.storeContentMedia(
        generated.map(url => ({ type: "image", url }) satisfies ResolvedImageContentItem),
        { userId, scope: "generated-images", origin: "generated", listed: true, abortSignal: options?.abortSignal },
      );
      const generationModel = model || this.imageService.getDefaultModel();
      return Promise.all(stored.map(async item => {
        if (item.type !== "image") throw new Error("Generated image was not stored as image media");
        return this.mediaRepository.updateGenerationDetails(item.mediaId, { prompt, generationModel });
      }));
    }, options?.abortSignal);
    const media = await Promise.all(saved.map(item => mediaStage('image', 'delivery', async () =>
      MediaMapper.toDto(item, await this.mediaDeliveryService.createDeliveryUrl(item)))));
    return { urls: media.map(item => item.signedUrl), media };
  }
}
