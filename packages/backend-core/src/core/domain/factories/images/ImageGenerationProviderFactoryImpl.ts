import { inject, injectable, multiInject, optional } from "inversify";
import { collectProviderModels } from "../../services/models/ProviderCatalog.js";
import { ImageGenerationProviderFactory } from "./ImageGenerationProviderFactory.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { ImageGenerationModelInfo } from "../../models/images/ImageGenerationModelInfo.js";
import { ImageGenerationProvider } from "../../ports/ai/images/ImageGenerationProvider.js";
import { LoggerService } from "../../ports/services/LoggerService.js";

@injectable()
export class ImageGenerationProviderFactoryImpl implements ImageGenerationProviderFactory {
  constructor(
    @multiInject(CoreTypes.ImageGenerationProvider) private readonly imageGenerationServices: ImageGenerationProvider[],
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ImageGenerationDefaultModel) @optional() private readonly defaultModel = 'openai/gpt-image-2.5-flare',
  ) {
  }

  getService(model: string): ImageGenerationProvider {
    // Find the first provider whose id matches the start of the model string
    const provider = this.imageGenerationServices.find(p => model.startsWith(`${p.id}/`));
    if (provider) {
      return provider;
    }
    this.loggerService.info(`Unsupported image model provider: ${model}`);
    throw new Error(`Unsupported image model provider: ${model}`);
  }

  getModels(): ImageGenerationModelInfo[] {
    return collectProviderModels(this.imageGenerationServices, provider => provider.getModels(), this.loggerService);
  }

  getDefaultModel(): string {
    return this.defaultModel;
  }
}
