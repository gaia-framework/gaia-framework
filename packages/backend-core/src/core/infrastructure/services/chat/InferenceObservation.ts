import { providerFailure } from '../telemetry/providerFailure.js';
import type { ResponseStreamEvent } from 'openai/resources/responses/responses.js';
import type { ChatCompletion } from '../../models/chat/completions/ChatCompletion.js';
import { chatCompletionUsage, responseUsage } from './ProviderRequestUsage.js';
import { observeInference, startInference, type InferenceResult, type InferenceTelemetry } from '../telemetry/InferenceTelemetry.js';

type Open<T> = () => PromiseLike<AsyncIterable<T>>;
type ChunkObserver<T> = (chunk: T, result: InferenceResult, attempt: InferenceTelemetry) => void;

async function* observedEvents<T>(
  upstream: AsyncIterable<T>, observe: ChunkObserver<T>, attempt: InferenceTelemetry, signal?: AbortSignal | null,
): AsyncGenerator<T> {
  const result: InferenceResult = {};

  try {
    for await (const chunk of upstream) {
      try {
        observe(chunk, result, attempt);
      } catch { /* Never reject or alter an event the provider's decoder can handle. */ }

      yield chunk;
    }

    if (!result.outcome && signal?.aborted) attempt.fail(signal.reason, signal, result.usage);
    result.outcome ??= 'incomplete';
  } catch (error) {
    attempt.fail(error, signal, result.usage);
    throw error;
  } finally {
    attempt.finish({ ...result, outcome: result.outcome ?? 'cancelled' });
  }
}

export async function observeStream<T, S extends AsyncIterable<T> = AsyncIterable<T>>(
  model: string, open: () => PromiseLike<S>, observe: ChunkObserver<T>, signal?: AbortSignal | null,
  operation: 'chat' | 'generate_content' = 'chat',
): Promise<S | AsyncGenerator<T>> {
  const attempt = startInference(model, operation, true);
  if (!attempt) return open();

  try {
    const upstream = await attempt.run(open);

    return observedEvents(upstream, observe, attempt, signal);
  } catch (error) {
    attempt.fail(error, signal);
    throw error;
  }
}

export function observeChatCompletion(model: string, request: () => PromiseLike<ChatCompletion>, signal?: AbortSignal | null) {
  return observeInference(model, request, completion => ({
    outcome: chatOutcome(completion.choices[0]?.finish_reason),
    usage: chatCompletionUsage(completion.usage),
  }), signal);
}

function chatOutcome(reason: unknown) {
  return reason === 'stop' || reason === 'tool_calls' || reason === 'function_call' ? 'completed' : 'incomplete';
}

interface ChatChunk {
  choices?: readonly { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: unknown;
  x_groq?: { usage?: unknown };
}

export function observeChatStream<T extends ChatChunk>(model: string, open: Open<T>, signal?: AbortSignal | null) {
  return observeStream<T>(model, open, (chunk, result, attempt) => {
    const choice = chunk.choices?.[0];
    const usage = chunk.usage ?? chunk.x_groq?.usage;

    attempt.chunk(!!choice?.delta?.content);
    if (choice?.finish_reason) result.outcome = chatOutcome(choice.finish_reason);
    // Usage can follow finish_reason in the last chunk. Never sum cumulative snapshots.
    if (usage) result.usage = chatCompletionUsage(usage);
  }, signal);
}

export function observeResponsesRequest<T extends { status?: string; usage?: unknown }>(
  model: string, request: () => PromiseLike<T>, signal?: AbortSignal | null,
) {
  return observeInference(model, request, response => ({
    outcome: responsesOutcome(response.status),
    failure: response.status === 'failed' ? providerFailure(response) : undefined,
    usage: responseUsage(response.usage),
  }), signal);
}

function responsesOutcome(status?: string) {
  switch (status) {
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    case 'completed':
    case undefined: return 'completed';
    default: return 'incomplete';
  }
}

export function observeResponsesStream(model: string, open: Open<ResponseStreamEvent>, signal?: AbortSignal | null) {
  return observeStream<ResponseStreamEvent>(model, open, (event, result, attempt) => {
    attempt.chunk(event.type === 'response.output_text.delta' && !!event.delta);

    if (event.type === 'response.completed' || event.type === 'response.failed' || event.type === 'response.incomplete') {
      result.outcome = responsesOutcome(event.type.slice('response.'.length));
      result.usage = responseUsage(event.response.usage);
      if (event.type === 'response.failed') result.failure = providerFailure(event.response);
      // The consumer may await accounting and persistence before advancing the stream.
      attempt.finish(result);
    }

    if (event.type === 'error') attempt.finish({ outcome: 'failed', failure: providerFailure(event) });
  }, signal);
}
