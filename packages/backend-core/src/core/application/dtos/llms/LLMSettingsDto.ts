
import type { ReasoningEffort } from "../../../domain/models/llms/LLMSettings.js";

export interface LLMSettingsDto {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  reasoningEffort?: ReasoningEffort;
}
