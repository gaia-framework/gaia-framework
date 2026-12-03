import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import { VideoService } from './VideoService.js';
import { VideoGenerationProviderFactory } from '../../factories/videos/VideoGenerationProviderFactory.js';
import { VideoGenerationModelInfo } from '../../models/videos/VideoGenerationModelInfo.js';
import type { GenerateVideoParams } from '../../ports/ai/videos/VideoGenerationProvider.js';
import {
  normalizeVideoModel,
  validateVideoOptions,
} from '../../models/videos/VideoGenerationRequest.js';

@injectable()
export class VideoServiceImpl implements VideoService {
  constructor(
    @inject(CoreTypes.VideoGenerationProviderFactory)
    private readonly videoGenerationServiceFactory: VideoGenerationProviderFactory,
  ) {}

  async generateVideo(
    prompt: string,
    model?: string,
    options?: Omit<GenerateVideoParams, 'prompt' | 'model'>,
  ): Promise<Uint8Array> {
    const modelToUse = normalizeVideoModel(
      model ?? this.videoGenerationServiceFactory.getDefaultModel(),
    );
    if (options) {
      validateVideoOptions(modelToUse, options);
    }

    const service = this.videoGenerationServiceFactory.getService(modelToUse);
    return service.generateVideo({ ...options, prompt, model: modelToUse });
  }

  getModels(): VideoGenerationModelInfo[] {
    return this.videoGenerationServiceFactory.getModels();
  }

  getDefaultModel(): string {
    return this.videoGenerationServiceFactory.getDefaultModel();
  }
}
