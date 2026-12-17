import type { ImageOutputOptions } from "../../models/images/ImageOutputOptions.js";
import { inject, injectable } from "inversify";
import { ImageGenerationModelInfo } from "../../models/images/ImageGenerationModelInfo.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ImageService } from "./ImageService.js";
import { ImageGenerationProviderFactory } from "../../factories/images/ImageGenerationProviderFactory.js";
import { ImageGenerationProvider } from "../../ports/services/index.js";
import { validateGenerationOutputOptions } from './ImageGenerationOptionsPolicy.js';

@injectable()
export class ImageServiceImpl implements ImageService {
  constructor(
    @inject(CoreTypes.ImageGenerationProviderFactory) private readonly imageGenerationServiceFactory: ImageGenerationProviderFactory,
  ) {
  }

  generateImages(
    prompt: string,
    model?: string,
    numberOfImages?: number,
    options?: ImageOutputOptions & { size?: string; abortSignal?: AbortSignal },
    userId?: string,
  ): Promise<string[]> {
    let modelToUse = model ?? this.imageGenerationServiceFactory.getDefaultModel();

    const service: ImageGenerationProvider = this.imageGenerationServiceFactory.getService(modelToUse);
    if (options) validateGenerationOutputOptions(options, service.getModels()?.find(model => model.id === modelToUse)?.capabilities);
    return service.generateImages({ prompt, model: modelToUse, numberOfImages, ...options }, userId);
  }

  getModels(): ImageGenerationModelInfo[] {
    return this.imageGenerationServiceFactory.getModels();
  }

  getDefaultModel(): string {
    return this.imageGenerationServiceFactory.getDefaultModel();
  }
}
