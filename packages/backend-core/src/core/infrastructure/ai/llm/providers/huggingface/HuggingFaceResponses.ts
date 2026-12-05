import type { Responses } from 'openai/resources/responses/responses.js';
import { AIExecutionFailure, createAIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';

export function huggingFaceRequest(request: Responses.ResponseCreateParamsNonStreaming) {
  const tools = request.tools?.filter(tool => tool.type === 'function');
  return {
    ...request, tools: tools?.length ? tools : undefined,
    tool_choice: tools?.length ? request.tool_choice : undefined, parallel_tool_calls: undefined,
  };
}

function failed(message?: string): never {
  // The router can return HTTP 200 and embed the underlying provider's 402 in the response.
  if (/^402\b/.test(message ?? '')) {
    throw new AIExecutionFailure({
      code: 'provider_access_denied', category: 'provider_permission', statusCode: 402, retryable: false,
      message: 'Hugging Face inference credits are required for this route. Check the provider account billing settings.',
    });
  }

  throw createAIExecutionFailure('provider_unavailable');
}

export function validateHuggingFaceResponse(response: Pick<Responses.Response, 'status' | 'error'>) {
  if (response.status === 'failed' || response.error) failed(response.error?.message);
  if (response.status !== 'completed') throw createAIExecutionFailure('llm_response_incomplete');
}

export async function* huggingFaceStream(events: AsyncIterable<Responses.ResponseStreamEvent>) {
  let completed = false;

  for await (const event of events) {
    if (event.type === 'error') failed(event.message);
    if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'response.completed') {
      validateHuggingFaceResponse(event.response);
      completed = true;
    }

    yield event;
  }

  if (!completed) throw createAIExecutionFailure('llm_response_incomplete');
}
