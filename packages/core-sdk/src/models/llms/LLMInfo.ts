import type { BaseModelInfo } from "../catalog";
import type { ReasoningEffort } from "./LLMSettings";

export interface LLMInfo extends BaseModelInfo {
  type: "llm";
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
  outputModalities?: Array<"text" | "image" | "audio">;
}
