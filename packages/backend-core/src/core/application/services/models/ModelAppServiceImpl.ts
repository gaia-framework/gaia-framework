import { inject, injectable, multiInject } from "inversify";
import { ModelInfo } from "../../../domain/models/models/ModelInfo.js";
import { ImageGenerationModelInfo } from "../../../domain/models/images/ImageGenerationModelInfo.js";
import { LLMProvider } from "../../../domain/ports/ai/llm/LLMProvider.js";
import { EmbeddingService } from "../../../domain/services/memory/EmbeddingService.js";
import { ImageService } from "../../../domain/services/media/ImageService.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import { LLMInfoDto } from "../../dtos/llms/index.js";
import { LLMInfoMapper } from "../../mappers/llms/LLMInfoMapper.js";
import { ModelAppService } from "./ModelAppService.js";
import { EmbeddingModelInfo } from "../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { VideoGenerationModelInfo } from "../../../domain/models/videos/VideoGenerationModelInfo.js";
import { VideoService } from "../../../domain/services/media/VideoService.js";
import { ModelService } from "../../../domain/services/models/ModelService.js";
import { SpeechProviderFactory } from "../../../domain/factories/speech/SpeechProviderFactory.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../../../domain/models/speech/SpeechModelInfo.js";

@injectable()
export class ModelAppServiceImpl implements ModelAppService {
  constructor(
    @inject(CoreTypes.EmbeddingService) private readonly embeddingService: EmbeddingService,
    @inject(CoreTypes.ImageService) private readonly imageService: ImageService,
    @inject(CoreTypes.VideoService) private readonly videoService: VideoService,
    @multiInject(CoreTypes.LLMProvider) private readonly languageModelServices: LLMProvider[],
    @inject(CoreTypes.ModelService) private readonly modelService: ModelService,
    @inject(CoreTypes.SpeechProviderFactory) private readonly speechProviderFactory: SpeechProviderFactory,
  ) {
  }

  getDefaultModel(): string {
    return this.modelService.getDefaultModel();
  }

  async getModels(type?: string): Promise<ModelInfo[]> {
    if (type === "image") return this.getImageModels();
    if (type === "video") return this.getVideoModels();

    const llmModels = await this.getLLMModels();
    const embeddingModels = await this.getEmbeddingModels();
    const imageModels = await this.getImageModels();
    const videoModels = await this.getVideoModels();
    const speechToTextModels = await this.getSpeechToTextModels();
    const textToSpeechModels = await this.getTextToSpeechModels();

    const allModels = [
      ...llmModels,
      ...embeddingModels,
      ...imageModels,
      ...videoModels,
      ...speechToTextModels,
      ...textToSpeechModels,
    ];
  
    const filteredModels = type
      ? allModels.filter(m => m.type === type)
      : allModels;
  
    return filteredModels;
  }

  async getLLMModels(): Promise<LLMInfoDto[]> {
    const modelPromises = this.languageModelServices.map(service => service.getModels());
    const modelArrays = await Promise.all(modelPromises);
    return modelArrays.flat().map(LLMInfoMapper.toDto)
  }

  async getEmbeddingModels(): Promise<EmbeddingModelInfo[]> {
    return this.embeddingService.getModels();
  }

  async getImageModels(): Promise<ImageGenerationModelInfo[]> {
    return this.imageService.getModels();
  }

  async getVideoModels(): Promise<VideoGenerationModelInfo[]> {
    return this.videoService.getModels();
  }

  async getSpeechToTextModels(): Promise<SpeechToTextModelInfo[]> {
    return this.speechProviderFactory.listSpeechToTextModels();
  }

  async getTextToSpeechModels(): Promise<TextToSpeechModelInfo[]> {
    return this.speechProviderFactory.listTextToSpeechModels();
  }
}
