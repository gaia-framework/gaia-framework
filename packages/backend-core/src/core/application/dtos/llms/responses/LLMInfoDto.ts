import { BaseModelInfoDto } from "../../models/BaseModelInfoDto.js";
import { LLMSettingsDto } from "../LLMSettingsDto.js";
import type { VideoUnderstandingCapabilities, ModelInputLimits, ModelModality } from "../../../../domain/models/llms/LLMInfo.js";
import type { ReasoningEffort } from "../../../../domain/models/llms/LLMSettings.js";

export interface LLMInfoDto extends BaseModelInfoDto {
  type: 'llm';
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsTools?: boolean;
  /** Named tools executed by the provider independently of GAIA function calling. */
  supportedHostedTools?: string[];
  supportsConversationalImageEditing?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  supportsAgenticVideo?: boolean;
  inputModalities?: string[];
  supportsFastMode?: boolean;
  videoUnderstanding?: VideoUnderstandingCapabilities;
  inputLimits?: ModelInputLimits;
  outputModalities?: ModelModality[];
  defaultSettings?: LLMSettingsDto;
}
