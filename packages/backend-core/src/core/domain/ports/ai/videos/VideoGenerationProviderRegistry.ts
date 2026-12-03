import { VideoGenerationProvider } from "./VideoGenerationProvider.js";

export interface VideoGenerationProviderRegistry {
  getProvider(identifier: string): VideoGenerationProvider;
  getProviderForModel(model: string): Promise<VideoGenerationProvider>;
  getDefaultProvider(): VideoGenerationProvider;
}