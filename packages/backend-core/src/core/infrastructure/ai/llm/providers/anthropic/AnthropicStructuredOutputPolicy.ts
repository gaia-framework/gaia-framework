import type Anthropic from '@anthropic-ai/sdk';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';
import type { ReasoningEffort } from '../../../../../domain/models/llms/LLMSettings.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { LLMResponseIncompleteError } from '../../../../../domain/errors/LLMResponseIncompleteError.js';
import { anthropicModelInfo } from './AnthropicConfig.js';
import { ensureAnthropicTerminalResponse, getAnthropicTextContent } from './AnthropicResponsePolicy.js';
import { resolveAnthropicOutputConfig } from './AnthropicThinkingPolicy.js';

/** On Claude 5.6 an earlier text block can contain an abandoned JSON draft. */
export function completedSchemaText(message: Anthropic.Messages.Message): string | undefined {
  if (message.stop_reason !== 'end_turn') return undefined;
  const text = getAnthropicTextContent(message.content).at(-1)?.text;

  return text?.trim() ? text : undefined;
}

export function getFinalSchemaText(message: Anthropic.Messages.Message): string {
  ensureAnthropicTerminalResponse(message.stop_reason);
  if (message.stop_reason !== 'end_turn') throw new LLMResponseIncompleteError('anthropic_stop_sequence');

  const text = completedSchemaText(message);
  if (!text) throw new LLMResponseIncompleteError('anthropic_missing_schema_text');

  return text;
}

export function supportsAnthropicStructuredOutput(model: string): boolean {
  const info = anthropicModelInfo.find(candidate => candidate.id === model);

  return info !== undefined && /^claude-(?:(?:opus|sonnet|haiku)-4-[56]|opus-4-[78]|(?:opus|sonnet|fable)-5|haiku-5-5)(?:$|-)/.test(info.providerModel);
}

export function assertAnthropicStructuredOutput(
  model: string,
  outputSchema: LLMResponseOptions['outputSchema'],
  hasTools: boolean,
): void {
  if (outputSchema && (!supportsAnthropicStructuredOutput(model) || hasTools)) {
    throw createAIExecutionFailure('provider_request_rejected');
  }
}

export function anthropicStructuredOutputConfig(
  model: string,
  providerModel: string,
  effort: ReasoningEffort | undefined,
  outputSchema: LLMResponseOptions['outputSchema'],
  hasTools = false,
): Anthropic.Messages.OutputConfig | undefined {
  assertAnthropicStructuredOutput(model, outputSchema, hasTools);

  const config = resolveAnthropicOutputConfig(providerModel, effort);

  return outputSchema
    ? { ...config, format: { type: 'json_schema', schema: outputSchema.schema } }
    : config;
}
