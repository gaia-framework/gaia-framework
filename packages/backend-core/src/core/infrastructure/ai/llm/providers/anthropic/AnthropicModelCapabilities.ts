import type { ReasoningEffort } from "../../../../../domain/models/llms/LLMSettings.js";
import {
  CONTEXT_SUMMARY_INSTRUCTIONS,
  CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES,
} from "../../context/PortableContextAdapter.js";

export type AnthropicReasoningEffort = Extract<ReasoningEffort, "low" | "medium" | "high" | "xhigh" | "max">;

const FULL_EFFORT_RANGE: readonly AnthropicReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_RANGE_WITHOUT_XHIGH: readonly AnthropicReasoningEffort[] = ["low", "medium", "high", "max"];

// A dated snapshot or named variant may follow the version; another version number may not.
const FULL_EFFORT_MODEL = /^claude-(?:fable-5(?:-[12])?|(?:opus|sonnet)-5(?:-5)?|haiku-5-5|opus-4-[78])(?:$|-(?:\d{8}|[a-z]))/;
const EFFORT_WITHOUT_XHIGH_MODEL = /^claude-(?:opus|sonnet)-4-6(?:$|-(?:\d{8}|[a-z]))/;
const REFUSES_LITERAL_VALUE_SUMMARY_MODEL = /^claude-opus-5(?:$|-(?:\d{8}|[a-z]))/;
const SUMMARIZED_THINKING_MODEL = /^claude-(?:(?:opus|sonnet|haiku)-5-5|fable-5-[12]|opus-4-[78])(?:$|-(?:\d{8}|[a-z]))/;

export function isClaude56Model(providerModel: string): boolean {
  return providerModel === 'claude-opus-5-6' || providerModel === 'claude-sonnet-5-6';
}

export function isFullEffortClaudeModel(providerModel: string): boolean {
  return isClaude56Model(providerModel) || FULL_EFFORT_MODEL.test(providerModel);
}

export function usesSummarizedClaudeThinking(providerModel: string): boolean {
  return isClaude56Model(providerModel) || SUMMARIZED_THINKING_MODEL.test(providerModel);
}

export function isEffortWithoutXHighClaudeModel(providerModel: string): boolean {
  return EFFORT_WITHOUT_XHIGH_MODEL.test(providerModel);
}

/** Azure deployments pass their template's base model, never a customer deployment name. */
export function getAnthropicReasoningEfforts(providerModel: string): readonly AnthropicReasoningEffort[] | undefined {
  if (isFullEffortClaudeModel(providerModel)) return FULL_EFFORT_RANGE;

  return isEffortWithoutXHighClaudeModel(providerModel) ? EFFORT_RANGE_WITHOUT_XHIGH : undefined;
}

export function resolveClaudeContextSummaryInstructions(providerModel: string): string {
  return REFUSES_LITERAL_VALUE_SUMMARY_MODEL.test(providerModel)
    ? CONTEXT_SUMMARY_INSTRUCTIONS_WITHOUT_LITERAL_VALUES
    : CONTEXT_SUMMARY_INSTRUCTIONS;
}
