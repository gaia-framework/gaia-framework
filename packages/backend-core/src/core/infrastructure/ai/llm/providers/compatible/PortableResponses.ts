import type { Responses } from 'openai/resources/responses/responses.js';
import { classifyAIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export function portableRequest(request: Responses.ResponseCreateParamsNonStreaming) {
  const tools = request.tools?.filter(tool => tool.type === 'function');

  return {
    model: request.model,
    input: request.input,
    instructions: request.instructions,
    store: false,
    max_output_tokens: request.max_output_tokens,
    text: request.text,
    ...(request.reasoning?.effort && { reasoning: { effort: request.reasoning.effort } }),
    ...(request.temperature !== undefined && { temperature: request.temperature }),
    ...(request.top_p !== undefined && { top_p: request.top_p }),
    ...(tools?.length && { tools, tool_choice: request.tool_choice }),
  };
}

export function validatePortableResponse(response: Pick<Responses.Response, 'status' | 'error'>) {
  if (response.error || response.status === 'failed') {
    throw createAIExecutionFailure('provider_unavailable');
  }

  if (response.status !== 'completed') {
    throw createAIExecutionFailure('llm_response_incomplete');
  }
}

export async function* portableStream(
  events: AsyncIterable<Responses.ResponseStreamEvent>,
  displayEvent?: (event: Responses.ResponseStreamEvent) => Responses.ResponseStreamEvent,
) {
  let completed = false;

  for await (const event of events) {
    if (event.type === 'error') {
      throw createAIExecutionFailure('provider_unavailable');
    }

    if (
      event.type === 'response.completed' ||
      event.type === 'response.failed' ||
      event.type === 'response.incomplete'
    ) {
      validatePortableResponse(event.response);
      completed = true;
    }

    yield displayEvent ? displayEvent(event) : event;
  }

  if (!completed) {
    throw createAIExecutionFailure('llm_response_incomplete');
  }
}

export function normalizeResponsesError(error: unknown): Error {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 401) return createAIExecutionFailure('provider_authentication_failed');
  if (status === 402 || status === 403) return createAIExecutionFailure('provider_access_denied');
  if (status === 404) return createAIExecutionFailure('provider_model_unavailable');
  return createAIExecutionFailure(classifyAIExecutionFailure(error).code);
}
