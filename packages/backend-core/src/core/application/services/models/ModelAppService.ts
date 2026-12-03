import { ImageGenerationModelInfo } from "../../../domain/models/images/ImageGenerationModelInfo.js";
import { VideoGenerationModelInfo } from "../../../domain/models/videos/VideoGenerationModelInfo.js";
import { ModelType } from "../../../domain/types/ModelType.js";
import { EmbeddingModelInfoDto } from "../../dtos/embeddings/responses/EmbeddingModelInfoDto.js";
import { LLMInfoDto } from "../../dtos/llms/responses/LLMInfoDto.js";
import { ModelInfo } from "../../../domain/models/models/ModelInfo.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../../../domain/models/speech/SpeechModelInfo.js";

export interface ModelAppService {
  getDefaultModel(): string;
  getModels(type?: ModelType): Promise<ModelInfo[]>;
  getLLMModels(): Promise<LLMInfoDto[]>;
  getEmbeddingModels(): Promise<EmbeddingModelInfoDto[]>;
  getImageModels(): Promise<ImageGenerationModelInfo[]>;
  getVideoModels(): Promise<VideoGenerationModelInfo[]>;
  getSpeechToTextModels(): Promise<SpeechToTextModelInfo[]>;
  getTextToSpeechModels(): Promise<TextToSpeechModelInfo[]>;
}
