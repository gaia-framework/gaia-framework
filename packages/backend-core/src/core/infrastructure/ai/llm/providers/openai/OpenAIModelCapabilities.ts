import type { ReasoningEffort } from "../../../../../domain/models/llms/LLMSettings.js";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

type Gpt6ResponsesModelProfile = Pick<LLMInfo,
  "supportsTools" | "supportsInstructions" | "supportsReasoning" |
  "inputModalities" | "outputModalities" | "maxContextLength" | "maxOutputTokens"
> & { supportsStructuredOutputs: boolean };

export function getGpt6ResponsesModelProfile(): Gpt6ResponsesModelProfile {
  return {
    supportsTools: true,
    supportsInstructions: true,
    supportsReasoning: true,
    supportsStructuredOutputs: true,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    maxContextLength: 1_050_000,
    maxOutputTokens: 128_000,
  };
}

// Explicit model families and snapshot aliases; no prefix-based capability guesses.
// Specs: https://developers.openai.com/api/docs/models and each model page.
type PolicyGroup = readonly [
  models: readonly string[],
  efforts: readonly ReasoningEffort[],
  sampling: "never" | "without_reasoning",
];
const groups: readonly PolicyGroup[] = [
  [["gpt-6-sol","gpt-6-luna","gpt-6.1-terra"], ["none","low","medium","high","xhigh","max"], "without_reasoning"],
  [["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"], ["low","medium","high","xhigh","max"], "never"],
  [["gpt-4o-audio-preview","gpt-4o-mini-audio-preview","gpt-4o-mini-transcribe","gpt-4o-transcribe","gpt-5-chat-latest"], [], "never"],
  [["gpt-5","gpt-5-mini","gpt-5-nano"], ["minimal","low","medium","high"], "never"],
  [["gpt-5-pro-2025-10-06","gpt-5-pro"], ["high"], "never"],
  [["gpt-5.1","gpt-5.1-2025-11-13"], ["none","low","medium","high"], "never"],
  [["gpt-5.1-codex"], ["low","medium","high"], "never"],
  [["gpt-5.1-codex-max","gpt-5.2-codex","gpt-5.3-codex"], ["low","medium","high","xhigh"], "never"],
  [["gpt-5.2","gpt-5.2-2025-12-11","gpt-5.4","gpt-5.4-2026-03-05","gpt-5.5"], ["none","low","medium","high","xhigh"], "without_reasoning"],
  [["gpt-5.2-pro","gpt-5.2-pro-2025-12-11","gpt-5.5-pro"], ["medium","high","xhigh"], "never"],
  [["gpt-5.4-nano","gpt-5.4-mini"], ["none","low","medium","high","xhigh"], "never"],
  [["gpt-5.6","gpt-5.6-sol","gpt-5.6-terra","gpt-5.6-luna"], ["none","low","medium","high","xhigh","max"], "without_reasoning"],
];

const policies = new Map(groups.flatMap(([models, supportedReasoningEfforts, samplingParameters]) =>
  models.map(model => [model, { supportedReasoningEfforts, samplingParameters }] as const),
));

export function getOpenAIModelCapabilities(providerModel: string) {
  const policy = policies.get(providerModel);
  if (!policy) throw new Error(`OpenAI model ${providerModel} requires an explicit settings policy.`);
  return policy;
}
