import type { VideoGenerationOptions } from '../../../../domain/models/videos/VideoGenerationRequest.js';

export interface VideoGenerationDto extends VideoGenerationOptions {
  prompt: string;
  model?: string;
}
