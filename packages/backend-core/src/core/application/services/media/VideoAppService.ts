import type { MediaDto } from '../../dtos/media/responses/MediaDto.js';
import type { VideoGenerationOptions } from '../../../domain/models/videos/VideoGenerationRequest.js';

export interface VideoGenerationResult {
  urls: string[];
  media: MediaDto[];
}

export interface VideoAppService {
  generateVideo(
    userId: string,
    prompt: string,
    model?: string,
    options?: VideoGenerationOptions,
    signal?: AbortSignal,
  ): Promise<VideoGenerationResult>;
}
