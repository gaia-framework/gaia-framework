import type { MusicProviderRegistry } from "../../../domain/services/media/MusicProviderRegistry.js";
import { ModelType } from "../../../domain/types/ModelType.js";
import { discoverProviderModels } from "../../../domain/services/models/ProviderCatalog.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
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
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MusicProviderRegistry) private readonly music?: MusicProviderRegistry,
  ) {
  }

  getDefaultModel(): string {
    return this.modelService.getDefaultModel();
  }

  async getModels(type?: string): Promise<ModelInfo[]> {
    // Released clients decode a closed union on unfiltered catalogs. Music is opt-in.
    if (type === ModelType.MUSIC) return this.music?.models() ?? [];

    const catalogs = new Map<string, () => Promise<ModelInfo[]>>([
      [ModelType.LLM, () => this.getLLMModels()],
      [ModelType.EMBEDDING, () => this.getEmbeddingModels()],
      [ModelType.IMAGE, () => this.getImageModels()],
      [ModelType.VIDEO, () => this.getVideoModels()],
      [ModelType.SPEECH_TO_TEXT, () => this.getSpeechToTextModels()],
      [ModelType.TEXT_TO_SPEECH, () => this.getTextToSpeechModels()],
    ]);
    if (type !== undefined) return catalogs.get(type)?.() ?? [];

    // A custom catalog service may fail before it can enumerate individual providers.
    const groups = await Promise.all(Array.from(catalogs, async ([category, list]) => {
      try {
        return await list();
      } catch {
        this.logger.warn("Model catalog category is unavailable", { category });
        return [];
      }
    }));
    return groups.flat();
  }

  async getLLMModels(): Promise<LLMInfoDto[]> {
    const { models } = await discoverProviderModels(
      this.languageModelServices,
      async provider => (await provider.getModels()).map(LLMInfoMapper.toDto),
      this.logger,
    );
    return models;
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
