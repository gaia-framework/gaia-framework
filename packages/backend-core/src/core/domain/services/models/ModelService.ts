import { LLMInfo } from "../../models/llms/LLMInfo.js";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";

/** Reserve a quarter of the window, up to 4K tokens, absent a selected output size. */
export function defaultOutputReservation(window: number): number {
  return Math.min(4_096, Math.max(1, Math.floor(window / 4)));
}

export interface ModelService {
  getModels(): Promise<Array<LLMInfo>>;
  /** Uses the existing selected-provider catalog cache for per-model capabilities. */
  getModelInfo?(model: string): Promise<LLMInfo | undefined>;
  getDefaultModel(): string;
  isValidModel(model: string): Promise<boolean>;
  resolveModel(model?: string | null): Promise<string>;
  validateSettings?(model: string, settings?: LLMSettings): Promise<void>;
  getMaxTokensForModel(model: string, requestedMaxOutputTokens?: number, contextWindowTokens?: number): Promise<number>;
}
