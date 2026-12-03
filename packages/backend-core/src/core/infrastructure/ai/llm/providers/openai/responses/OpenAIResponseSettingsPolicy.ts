import type { Reasoning } from "openai/resources/shared.js";
import type { LLMInfo } from "../../../../../../domain/models/llms/LLMInfo.js";
import type { LLMSettings } from "../../../../../../domain/models/llms/LLMSettings.js";
import type { OpenAIModelInfo } from "../OpenAIConfig.js";
import { AIExecutionFailure } from "../../../../../../domain/errors/AIExecutionFailure.js";

export class OpenAIReasoningEffortNotSupportedError extends AIExecutionFailure {
  constructor(model: string, effort: string, allowed: readonly string[]) {
    super({
      code: "provider_request_rejected",
      message: `Model ${model} does not support reasoning effort "${effort}". Allowed: ${allowed.join(", ") || "model default only"}.`,
      retryable: false,
      category: "request_rejected",
      statusCode: 422,
    });
    this.name = "OpenAIReasoningEffortNotSupportedError";
  }
}

/** One policy for every Responses request, including tool and approval continuations. */
export function resolveOpenAIResponseSettings(
  model: LLMInfo & { baseModel?: string },
  settings?: LLMSettings | null,
): { reasoning?: Reasoning; temperature?: number; top_p?: number } {
  const definition = model as Partial<OpenAIModelInfo>;
  const supported = model.supportedReasoningEfforts;
  let effort = settings?.reasoningEffort;
  const isAstra = (model.baseModel ?? model.providerModel) === "gpt-6-astra";
  if (isAstra && (effort === "none" || effort === "minimal")) {
    effort = "low";
  }
  if (effort && supported && !supported.includes(effort)) {
    throw new OpenAIReasoningEffortNotSupportedError(model.id, effort, supported);
  }
  if (effort && !supported && !["none", "low", "medium", "high"].includes(effort)) {
    throw new OpenAIReasoningEffortNotSupportedError(model.id, effort, ["none", "low", "medium", "high"]);
  }

  // Compatible deployments without explicit metadata retain their existing request behavior.
  const supportsReasoning = supported
    ? supported.length > 0
    : model.providerModel.includes("gpt-5");
  const samplingPolicy = definition.samplingParameters;
  const legacySampling = ["gpt-5.2", "gpt-5.4", "gpt-5.5", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"]
    .includes(model.providerModel);
  const allowSampling = !isAstra && (samplingPolicy === "without_reasoning" || (!samplingPolicy && legacySampling))
    && (!supportsReasoning || effort === "none");

  return {
    ...(supportsReasoning ? { reasoning: { summary: "detailed" as const, ...(effort ? { effort } : {}) } } : {}),
    ...(allowSampling && settings?.temperature !== undefined ? { temperature: settings.temperature } : {}),
    ...(allowSampling && settings?.topP !== undefined ? { top_p: settings.topP } : {}),
  };
}
