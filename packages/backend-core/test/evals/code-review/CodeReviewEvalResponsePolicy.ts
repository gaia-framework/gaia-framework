import type { AgentInvocationService } from "../../../src/core/application/services/agents/AgentInvocationService.js";
import { LLMResponseIncompleteError } from "../../../src/core/domain/errors/LLMResponseIncompleteError.js";
import type { CodeReviewEvalResponsesTarget } from "./CodeReviewEvalResponsesClient.js";

type AgentInvocationRequest = Parameters<AgentInvocationService["invoke"]>[0];

export function buildCodeReviewEvalResponseRequest(
  request: AgentInvocationRequest,
  target: Pick<CodeReviewEvalResponsesTarget, "providerModel" | "supportsReasoning">,
) {
  return {
    model: target.providerModel,
    instructions: request.instructions,
    input: request.input,
    ...(target.supportsReasoning ? {
      reasoning: { effort: request.settings?.reasoningEffort ?? "medium" },
    } : {}),
    max_output_tokens: request.settings?.maxTokens ?? 4_000,
    store: false,
    ...(request.outputFormat ? {
      text: {
        format: { type: request.outputFormat },
      },
    } : {}),
  } as const;
}

export function assertCompleteCodeReviewEvalResponse(
  required: boolean | undefined,
  response: {
    readonly status?: string | null;
    readonly incomplete_details?: { readonly reason?: string | null } | null;
  },
): void {
  if (required && response.status !== "completed") {
    throw new LLMResponseIncompleteError(
      response.incomplete_details?.reason ?? response.status ?? "unknown",
    );
  }
}
