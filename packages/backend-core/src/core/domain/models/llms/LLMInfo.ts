import { BaseModelInfo } from "../models/BaseModelInfo.js";
import { LLMSettings, ReasoningEffort } from "./LLMSettings.js";

export type ModelModality = 'text' | 'image' | 'audio';

export interface LLMInfo extends BaseModelInfo {
  type: 'llm';
  supportsTools?: boolean;
  supportsConversationalImageEditing?: boolean;
  supportsInstructions?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsVideoInput?: boolean;
  supportsAgenticVideo?: boolean;
  inputModalities?: ModelModality[];
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettings;
  disabled?: boolean;
  deprecated?: boolean;
}
