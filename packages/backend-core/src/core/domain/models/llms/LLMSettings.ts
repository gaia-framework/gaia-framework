
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface LLMSettings {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  // Provider support varies by model. "none" explicitly selects non-reasoning generation.
  reasoningEffort?: ReasoningEffort;
}
