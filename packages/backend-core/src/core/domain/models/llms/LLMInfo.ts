import { BaseModelInfo } from "../models/BaseModelInfo.js";
import { LLMSettings, ReasoningEffort } from "./LLMSettings.js";

export type ModelModality = 'text' | 'image' | 'audio';
export type ModelInputModality = ModelModality | 'video';

export interface LLMInfo extends BaseModelInfo {
  type: 'llm';
  supportsTools?: boolean;
  supportsConversationalImageEditing?: boolean;
  supportsInstructions?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsAgenticVideo?: boolean;
  inputModalities?: ModelInputModality[];
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettings;
  disabled?: boolean;
  deprecated?: boolean;
}
