import type { BaseModelInfo } from "../catalog";
import type { ReasoningEffort } from "./LLMSettings";

export interface LLMInfo extends BaseModelInfo {
  type: "llm";
  maxContextLength?: number;
  maxOutputTokens?: number;
  supportsTools?: boolean;
  supportsConversationalImageEditing?: boolean;
  supportsReasoning?: boolean;
  supportedReasoningEfforts?: readonly ReasoningEffort[];
  supportsAgenticVideo?: boolean;
  inputModalities?: Array<"text" | "image" | "audio" | "video">;
  outputModalities?: Array<"text" | "image" | "audio">;
}
