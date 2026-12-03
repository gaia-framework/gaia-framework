import { ImageGenerationProvider } from "../../ports/ai/images/ImageGenerationProvider.js";

export interface ImageGenerationProviderFactory {
  getService(model: string): ImageGenerationProvider;
  getModels(): any;
  getDefaultModel(): string;
}