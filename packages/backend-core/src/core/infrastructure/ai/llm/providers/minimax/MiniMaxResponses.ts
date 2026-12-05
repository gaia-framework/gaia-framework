import type { Responses } from 'openai/resources/responses/responses.js';
import { classifyAIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { toOpenAIResponsesInputItems } from '../openai/responses/OpenAIResponsesCheckpointCodec.js';

export function miniMaxRequest(
  request: Responses.ResponseCreateParamsNonStreaming,
): Responses.ResponseCreateParamsNonStreaming {
  if (request.text?.format && request.text.format.type !== 'text')
    throw createAIExecutionFailure('provider_request_rejected');

  const tools = request.tools?.map(tool => {
    if (tool.type !== 'function') throw createAIExecutionFailure('provider_request_rejected');
    return {
      type: tool.type,
      name: tool.name,
      parameters: tool.parameters,
      description: tool.description,
      strict: null,
    };
  });

  return {
    model: request.model,
    input: request.input,
    instructions: request.instructions,
    max_output_tokens: request.max_output_tokens,
    ...(request.reasoning?.effort && { reasoning: { effort: request.reasoning.effort } }),
    ...(tools?.length && { tools, tool_choice: 'auto' }),
  };
}

export function validateMiniMaxResponse(
  response: Pick<Responses.Response, 'model' | 'status' | 'output'>,
  expectedModel: string,
): void {
  if (response.model !== expectedModel) throw createAIExecutionFailure('provider_model_unavailable');
  if (response.status !== 'completed' || !Array.isArray(response.output)) {
    throw createAIExecutionFailure('llm_response_incomplete');
  }

  const hasAnswer = response.output.some(item => item.type === 'function_call' || (
    item.type === 'message' && item.phase !== 'commentary' &&
    item.content.some(part => part.type === 'output_text' && part.text)
  ));
  if (!hasAnswer) throw createAIExecutionFailure('llm_response_incomplete');
}

// Keep original reasoning items and IDs for tool replay. GAIA's display pipeline consumes summaries.
export function miniMaxDisplayOutput(output: Responses.ResponseOutputItem[]): Responses.ResponseOutputItem[] {
  return output.map(item => item.type === 'reasoning' && !item.summary?.length && item.content?.length
    ? { ...item, summary: item.content.map(part => ({ type: 'summary_text', text: part.text })) }
    : item);
}

export function replayMiniMaxToolTurn(
  output: Responses.ResponseOutputItem[],
  calls: Responses.ResponseFunctionToolCall[],
): Responses.ResponseInputItem[] {
  // Preserve the upstream item order and the canonical arguments GAIA approved for each call.
  const canonical = new Map(calls.map(call => [call.call_id, call]));
  return toOpenAIResponsesInputItems(output.map(item => {
    if (item.type !== 'function_call') return item;

    const call = canonical.get(item.call_id);
    if (!call) throw createAIExecutionFailure('llm_response_incomplete');

    return { ...item, arguments: call.arguments };
  }));
}

function verifyCompletedCalls(
  streamed: Map<string, Responses.ResponseFunctionToolCall>,
  output: Responses.ResponseOutputItem[],
) {
  for (const item of output) {
    if (item.type !== 'function_call') continue;

    const call = streamed.get(item.call_id);
    if (!call || call.name !== item.name || call.arguments !== item.arguments) {
      throw createAIExecutionFailure('llm_response_incomplete');
    }

    streamed.delete(item.call_id);
  }

  if (streamed.size > 0) throw createAIExecutionFailure('llm_response_incomplete');
}

export async function* miniMaxStream(
  events: AsyncIterable<Responses.ResponseStreamEvent>,
  expectedModel: string,
) {
  const calls = new Map<string, Responses.ResponseFunctionToolCall>();

  for await (const event of events) {
    if (event.type === 'response.output_item.done' && event.item.type === 'function_call') {
      if (calls.has(event.item.call_id)) throw createAIExecutionFailure('llm_response_incomplete');
      calls.set(event.item.call_id, event.item);
    }

    if (event.type === 'response.completed') {
      validateMiniMaxResponse(event.response, expectedModel);
      verifyCompletedCalls(calls, event.response.output);
      yield event;
      return;
    }

    if (event.type === 'response.failed' || event.type === 'response.incomplete') {
      // Let the shared stream settle this request's usage before it rejects the terminal status.
      yield event;
      throw createAIExecutionFailure('llm_response_incomplete');
    }

    if (event.type === 'error') throw createAIExecutionFailure('llm_response_incomplete');

    if (event.type === 'response.reasoning_text.delta') {
      yield { ...event, type: 'response.reasoning_summary_text.delta' as const, summary_index: event.content_index };
    } else if (event.type === 'response.reasoning_text.done') {
      yield { ...event, type: 'response.reasoning_summary_text.done' as const, summary_index: event.content_index };
    } else {
      yield event;
    }
  }

  throw createAIExecutionFailure('llm_response_incomplete');
}

export function normalizeMiniMaxError(error: unknown): Error {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 401) return createAIExecutionFailure('provider_authentication_failed');
  if (status === 402 || status === 403) return createAIExecutionFailure('provider_access_denied');
  if (status === 404) return createAIExecutionFailure('provider_model_unavailable');
  return createAIExecutionFailure(classifyAIExecutionFailure(error).code);
}
