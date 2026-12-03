import { VideoGenerationProvider } from "../../ports/ai/videos/VideoGenerationProvider.js";

  export interface VideoGenerationProviderFactory {
  getService(model: string): VideoGenerationProvider;
  getModels(): any;
  getDefaultModel(): string;
}