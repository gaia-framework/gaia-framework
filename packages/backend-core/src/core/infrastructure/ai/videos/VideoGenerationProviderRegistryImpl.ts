import { multiInject } from 'inversify';
import { VideoGenerationProvider } from '../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import CoreTypes from '../../di/types.js';
import { VideoGenerationProviderRegistry } from '../../../domain/ports/ai/videos/VideoGenerationProviderRegistry.js';
import { OMNI_VIDEO_MODEL, VERTEX_OMNI_VIDEO_MODEL, VideoGenerationFailure } from '../../../domain/models/videos/VideoGenerationRequest.js';

export class VideoGenerationProviderRegistryImpl implements VideoGenerationProviderRegistry {
  private readonly providerMap: Map<string, VideoGenerationProvider>;

  constructor(
    @multiInject(CoreTypes.VideoGenerationProvider)
    videoGenerationServices: VideoGenerationProvider[],
  ) {
    this.providerMap = new Map(videoGenerationServices.map((s) => [s.id, s]));
  }

  getProvider(identifier: string): VideoGenerationProvider {
    const provider = this.providerMap.get(identifier);
    if (!provider) {
      throw new Error(`No video provider for identifier: ${identifier}`);
    }
    return provider;
  }

  async getProviderForModel(model: string): Promise<VideoGenerationProvider> {
    for (const provider of this.providerMap.values()) {
      if (provider.getModels().some((m) => m.id === model)) {
        return provider;
      }
    }
    throw new VideoGenerationFailure(
      'video_model_unavailable',
      400,
      'The requested video model is not supported.',
    );
  }

  getDefaultProvider(): VideoGenerationProvider {
    const google = this.providerMap.get('google');
    if (google?.getModels().some(model => model.id === OMNI_VIDEO_MODEL)) return google;
    const vertex = this.providerMap.get('vertex');
    if (vertex?.getModels().some(model => model.id === VERTEX_OMNI_VIDEO_MODEL)) return vertex;
    throw new VideoGenerationFailure(
      'video_model_unavailable',
      503,
      'No default video model is enabled. Enable Google Omni or specify a configured video model.',
    );
  }
}
