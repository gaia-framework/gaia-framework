import { EmbeddingModelInfo } from "../embeddings/EmbeddingModelInfo.js";
import { ImageGenerationModelInfo } from "../images/ImageGenerationModelInfo.js";
import { LLMInfo } from "../llms/LLMInfo.js";
import type { MusicGenerationModelInfo } from "../../ports/ai/music/MusicGenerationProvider.js";
import { VideoGenerationModelInfo } from "../videos/VideoGenerationModelInfo.js";
import { SpeechToTextModelInfo, TextToSpeechModelInfo } from "../speech/SpeechModelInfo.js";

export type ModelInfo =
  | LLMInfo
  | EmbeddingModelInfo
  | ImageGenerationModelInfo
  | VideoGenerationModelInfo
  | MusicGenerationModelInfo
  | SpeechToTextModelInfo
  | TextToSpeechModelInfo;
