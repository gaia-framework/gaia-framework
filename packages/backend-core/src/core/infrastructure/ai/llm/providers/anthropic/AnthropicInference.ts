import type Anthropic from '@anthropic-ai/sdk';
import { anthropicUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { startInference, type InferenceTelemetry } from '../../../../services/telemetry/InferenceTelemetry.js';
import type { AnthropicMessageStream } from './AnthropicMessageStream.js';

async function* observeEvents(stream: AnthropicMessageStream, attempt: InferenceTelemetry, signal?: AbortSignal | null) {
  let stopped = false;

  try {
    for await (const event of stream) {
      attempt.chunk(event.type === 'content_block_delta' && event.delta.type === 'text_delta' && !!event.delta.text);
      if (event.type === 'message_stop') stopped = true;

      yield event;
    }

    if (!stopped) attempt.finish({ outcome: signal?.aborted ? 'cancelled' : 'incomplete' });
  } catch (error) {
    attempt.fail(error, signal);
    throw error;
  } finally {
    if (!stopped) attempt.finish({ outcome: 'cancelled' });
  }
}

/** Prepare provider options and validate the request before starting an attempt. */
export function openAnthropicStream(
  model: string, client: { messages: Pick<Anthropic['messages'], 'stream'> },
  ...args: Parameters<Anthropic['messages']['stream']>
): AnthropicMessageStream {
  return observeAnthropic(model, () => client.messages.stream(...args), args[1]?.signal);
}

/** Both buffered and streaming callers read the SDK's authoritative final message. */
export function observeAnthropic(
  model: string, open: () => AnthropicMessageStream, signal?: AbortSignal | null,
): AnthropicMessageStream {
  const attempt = startInference(model, 'chat', true);
  if (!attempt) return open();

  try {
    const stream = attempt.run(open);

    return {
      get currentMessage() {
        return stream.currentMessage;
      },
      abort() {
        attempt.finish({ outcome: 'cancelled' });
        stream.abort();
      },
      [Symbol.asyncIterator]: () => observeEvents(stream, attempt, signal),
      async finalMessage() {
        try {
          const message = await stream.finalMessage();

          attempt.finish({
            usage: anthropicUsage(message.usage),
            outcome: ['end_turn', 'stop_sequence', 'tool_use'].includes(message.stop_reason ?? '') ? 'completed' : 'incomplete',
          });

          return message;
        } catch (error) {
          attempt.fail(error, signal);
          throw error;
        }
      },
    };
  } catch (error) {
    attempt.fail(error, signal);
    throw error;
  }
}
