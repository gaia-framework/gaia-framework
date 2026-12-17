import { LLMInfo } from "../../models/llms/LLMInfo.js";
import type { LLMSettings } from "../../models/llms/LLMSettings.js";

/** Reserve a quarter of the window, up to 4K tokens, absent a selected output size. */
export function defaultOutputReservation(window: number): number {
  return Math.min(4_096, Math.max(1, Math.floor(window / 4)));
}

/** Shared by admission and execution of accounted model requests. */
export function accountedOutputTokens(model?: LLMInfo, settings?: LLMSettings | null): number {
  return settings?.maxTokens ?? model?.defaultSettings?.maxTokens ?? model?.maxOutputTokens ?? 8_192;
}

export interface ModelService {
  getModels(): Promise<Array<LLMInfo>>;
  /** Uses the existing selected-provider catalog cache for per-model capabilities. */
  getModelInfo?(model: string): Promise<LLMInfo | undefined>;
  getDefaultModel(): string;
  isValidModel(model: string): Promise<boolean>;
  resolveModel(model?: string | null): Promise<string>;
  validateSettings?(model: string, settings?: LLMSettings): Promise<void>;
  getMaxTokensForModel(
    model: string, requestedMaxOutputTokens?: number, contextWindowTokens?: number, automaticSettings?: LLMSettings,
  ): Promise<number>;
}
