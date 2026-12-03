import { LLMInfo } from "../../models/llms/LLMInfo.js";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";

export interface ModelService {
  getModels(): Promise<Array<LLMInfo>>;
  /** Uses the existing selected-provider catalog cache for per-model capabilities. */
  getModelInfo?(model: string): Promise<LLMInfo | undefined>;
  getDefaultModel(): string;
  isValidModel(model: string): Promise<boolean>;
  resolveModel(model?: string | null): Promise<string>;
  validateSettings?(model: string, settings?: LLMSettings): Promise<void>;
  getMaxTokensForModel(model: string, requestedMaxOutputTokens?: number): Promise<number>;
}
