import { inject, injectable, multiInject } from 'inversify';
import { VideoGenerationProviderFactory } from './VideoGenerationProviderFactory.js';
import CoreTypes from '../../../infrastructure/di/types.js';
import { LoggerService } from '../../ports/services/LoggerService.js';
import { VideoGenerationProvider } from '../../ports/ai/videos/VideoGenerationProvider.js';
import { VideoGenerationModelInfo } from '../../models/videos/VideoGenerationModelInfo.js';
import { VideoGenerationFailure } from '../../models/videos/VideoGenerationRequest.js';

@injectable()
export class VideoGenerationProviderFactoryImpl implements VideoGenerationProviderFactory {
  constructor(
    @multiInject(CoreTypes.VideoGenerationProvider)
    private readonly videoGenerationServices: VideoGenerationProvider[],
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {}

  getService(model: string): VideoGenerationProvider {
    const provider = this.videoGenerationServices.find((service) =>
      service.getModels().some((m) => m.id === model),
    );
    if (provider) {
      return provider;
    }
    this.loggerService.info('Unsupported video model requested');
    throw new VideoGenerationFailure(
      'video_model_unavailable',
      400,
      'The requested video model is not supported.',
    );
  }

  getModels(): VideoGenerationModelInfo[] {
    return this.videoGenerationServices.flatMap((service) => service.getModels());
  }

  getDefaultModel(): string {
    // Optionally, pick the first available model as default
    const allModels = this.getModels();
    return allModels.length > 0 ? allModels[0].id : '';
  }
}
