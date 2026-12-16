export type ModelType =
  | "llm"
  | "embedding"
  | "image"
  | "video"
  | "music"
  | "speech_to_text"
  | "text_to_speech";

export interface BaseModelInfo {
  id: string;
  providerModel: string;
  displayName: string;
  provider: string;
  type: ModelType;
}
