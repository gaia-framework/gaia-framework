import type { Responses } from 'openai/resources/responses/responses.js';
import { createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export function requestyRequest(request: Responses.ResponseCreateParamsNonStreaming) {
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

export function validateRequestyResponse(response: Pick<Responses.Response, 'status' | 'error'>) {
  if (response.error || response.status === 'failed') {
    throw createAIExecutionFailure('provider_unavailable');
  }

  if (response.status !== 'completed') {
    throw createAIExecutionFailure('llm_response_incomplete');
  }
}

export async function* requestyStream(events: AsyncIterable<Responses.ResponseStreamEvent>) {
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
      validateRequestyResponse(event.response);
      completed = true;
    }

    yield event;
  }

  if (!completed) {
    throw createAIExecutionFailure('llm_response_incomplete');
  }
}
