import { BaseModelInfoDto } from "../../models/BaseModelInfoDto.js";
import { LLMSettingsDto } from "../LLMSettingsDto.js";
import type { ModelModality } from "../../../../domain/models/llms/LLMInfo.js";
import type { ReasoningEffort } from "../../../../domain/models/llms/LLMSettings.js";

export interface LLMInfoDto extends BaseModelInfoDto {
  type: 'llm';
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsTools?: boolean;
  supportsConversationalImageEditing?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  supportsVideoInput?: boolean;
  supportsAgenticVideo?: boolean;
  inputModalities?: ModelModality[];
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettingsDto;
}
