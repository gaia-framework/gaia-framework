import { BaseModelInfo } from "../models/BaseModelInfo.js";
import { LLMSettings, ReasoningEffort } from "./LLMSettings.js";

export type ModelModality = 'text' | 'image' | 'audio';

export interface LLMInfo extends BaseModelInfo {
  type: 'llm';
  supportsTools?: boolean;
  /** Named tools executed by the provider independently of GAIA function calling. */
  supportedHostedTools?: string[];
  supportsConversationalImageEditing?: boolean;
  supportsInstructions?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsAgenticVideo?: boolean;
  inputModalities?: string[];
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettings;
  disabled?: boolean;
  deprecated?: boolean;
}
