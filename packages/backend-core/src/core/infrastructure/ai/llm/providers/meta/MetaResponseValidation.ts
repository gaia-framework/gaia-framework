import type { Responses } from 'openai/resources/responses/responses.js';
import { AIExecutionFailure } from '../../../../../domain/errors/AIExecutionFailure.js';
import { normalizeMetaError } from './MetaErrorPolicy.js';
import { metaModelInfo } from './MetaConfig.js';

export function validateMetaResponse(
  response: Pick<Responses.Response, 'model' | 'status'>,
  selectedModel: string,
): void {
  const expectedModel = metaModelInfo.find(
    (model) => model.id === selectedModel,
  )?.providerModel;

  if (!expectedModel || response.model !== expectedModel)
    throw new AIExecutionFailure({
      code: 'provider_model_unavailable',
      category: 'model_mismatch',
      statusCode: 502,
      retryable: false,
      message: 'Meta returned an unexpected model identity.',
    });

  if (response.status !== 'completed') throw incomplete();
}

export async function* validateMetaStream(
  stream: AsyncIterable<Responses.ResponseStreamEvent>,
  selectedModel: string,
): AsyncIterable<Responses.ResponseStreamEvent> {
  let completed = false;

  for await (const event of stream) {
    if (event.type === 'response.completed') {
      validateMetaResponse(event.response, selectedModel);
      completed = true;
    }
    if (event.type === 'response.incomplete') throw incomplete();
    if (event.type === 'response.failed' || event.type === 'error')
      throw normalizeMetaError(new Error('Meta stream failed'));
    yield event;
  }

  if (!completed) throw incomplete();
}

function incomplete(): AIExecutionFailure {
  return new AIExecutionFailure({
    code: 'llm_response_incomplete',
    category: 'response_incomplete',
    statusCode: 502,
    retryable: true,
    message: 'Meta ended the response before confirming completion.',
  });
}
