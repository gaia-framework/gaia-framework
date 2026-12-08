import type { ImageGenerationWorkflow } from '../../../domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageOutputOptions } from "../../../domain/models/images/ImageOutputOptions.js";
import type { MediaDto } from "../../dtos/media/responses/MediaDto.js";

export interface ImageGenerationResult {
  urls: string[];
  media: MediaDto[];
}

export interface ImageAppService {
  generateImages(
    userId: string,
    prompt: string,
    model?: string,
    numberOfImages?: number,
    options?: ImageGenerationWorkflow & ImageOutputOptions & { size?: string; abortSignal?: AbortSignal },
  ): Promise<ImageGenerationResult>;
}
