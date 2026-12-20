import type {
  ConverseCommandOutput,
  ConverseStreamOutput,
  StopReason,
  TokenUsage,
} from '@aws-sdk/client-bedrock-runtime';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import type { OpenAICompatibleChatCompletionChunk } from '../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js';

function finish(reason: StopReason | undefined, requireComplete: boolean) {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      if (!requireComplete) return 'length';
      throw createAIExecutionFailure('llm_output_limit_reached');
    case 'guardrail_intervened':
    case 'content_filtered':
      return 'content_filter';
  }

  throw createAIExecutionFailure('llm_response_incomplete');
}

function usage(value?: TokenUsage) {
  if (!value || value.inputTokens === undefined || value.outputTokens === undefined) return undefined;

  const input = value.inputTokens + (value.cacheReadInputTokens ?? 0) + (value.cacheWriteInputTokens ?? 0);

  return {
    prompt_tokens: input,
    completion_tokens: value.outputTokens,
    total_tokens: input + value.outputTokens,
  };
}

export function bedrockCompletion(result: ConverseCommandOutput, requireComplete: boolean) {
  const blocks = result.output?.message?.content ?? [];

  const calls = blocks.flatMap(({ toolUse }) =>
    toolUse
      ? [
          {
            id: toolUse.toolUseId,
            type: 'function',
            function: { name: toolUse.name, arguments: JSON.stringify(toolUse.input ?? {}) },
          },
        ]
      : [],
  );
  const text = blocks.map((block) => block.text ?? '').join('');
  const reason = finish(result.stopReason, requireComplete || calls.length > 0);
  if ((reason === 'tool_calls') !== Boolean(calls.length))
    throw createAIExecutionFailure('llm_response_incomplete');

  return {
    id: result.$metadata.requestId,
    usage: usage(result.usage),
    choices: [
      {
        index: 0,
        finish_reason: reason,
        message: { role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls }) },
      },
    ],
  };
}

export async function* bedrockChunks(
  events: AsyncIterable<ConverseStreamOutput>,
  requireComplete: boolean,
): AsyncGenerator<OpenAICompatibleChatCompletionChunk> {
  const slots = new Map<number, number>();
  let stopped = false;

  for await (const event of events) {
    const start = event.contentBlockStart;
    const delta = event.contentBlockDelta;
    if (start?.start?.toolUse && start.contentBlockIndex !== undefined) {
      const { name, toolUseId } = start.start.toolUse;
      const index = slots.size;
      slots.set(start.contentBlockIndex, index);

      yield {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index, type: 'function', id: toolUseId, function: { name } }] },
          },
        ],
      };
    } else if (delta?.delta?.toolUse?.input !== undefined) {
      const index = slots.get(delta.contentBlockIndex!);
      if (index === undefined) throw createAIExecutionFailure('llm_response_incomplete');

      yield {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index, function: { arguments: delta.delta.toolUse.input } }] },
          },
        ],
      };
    } else if (delta?.delta?.text) {
      yield { choices: [{ index: 0, delta: { content: delta.delta.text } }] };
    } else if (event.messageStop) {
      const reason = finish(event.messageStop.stopReason, requireComplete || slots.size > 0);
      if ((reason === 'tool_calls') !== Boolean(slots.size))
        throw createAIExecutionFailure('llm_response_incomplete');

      stopped = true;

      yield { choices: [{ index: 0, delta: {}, finish_reason: reason }] };
    } else if (event.metadata) {
      const chunk = { choices: [], usage: usage(event.metadata.usage) };

      yield chunk;
    } else if (event.throttlingException) {
      throw createAIExecutionFailure('provider_rate_limited');
    } else if (
      event.internalServerException ||
      event.serviceUnavailableException ||
      event.modelStreamErrorException
    ) {
      throw createAIExecutionFailure('provider_unavailable');
    } else if (event.validationException) {
      throw createAIExecutionFailure('provider_request_rejected');
    }
  }

  if (!stopped) throw createAIExecutionFailure('llm_response_incomplete');
}
