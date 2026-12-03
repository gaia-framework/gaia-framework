import { VideoGenerationModelInfo } from '../../models/videos/VideoGenerationModelInfo.js';
import type { GenerateVideoParams } from '../../ports/ai/videos/VideoGenerationProvider.js';

export interface VideoService {
  generateVideo(
    prompt: string,
    model?: string,
    options?: Omit<GenerateVideoParams, 'prompt' | 'model'>,
  ): Promise<Uint8Array>;

  getModels(): VideoGenerationModelInfo[];
  getDefaultModel(): string;
}
