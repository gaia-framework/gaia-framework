import type Anthropic from '@anthropic-ai/sdk';
import { anthropicUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { startInference, type InferenceTelemetry } from '../../../../services/telemetry/InferenceTelemetry.js';
import type { AnthropicMessageStream } from './AnthropicMessageStream.js';

class AnthropicUsageSnapshot {
  private readonly counts: Partial<Anthropic.Messages.MessageDeltaUsage> = {};

  constructor(private readonly stream: AnthropicMessageStream) { }

  observe(event: Anthropic.Messages.MessageStreamEvent): void {
    if (event.type !== 'message_start' && event.type !== 'message_delta') return;

    // Delta counts are cumulative. Null fields leave the previous count unchanged.
    const usage = event.type === 'message_start' ? event.message?.usage : event.usage;
    if (usage?.output_tokens_details) this.counts.output_tokens_details = usage.output_tokens_details;
    for (const key of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'] as const) {
      const count = usage?.[key];
      if (count != null) this.counts[key] = count;
    }
  }

  interrupted() {
    // Buffered callers await finalMessage without iterating events.
    return anthropicUsage(this.stream.currentMessage?.usage ?? this.counts);
  }
}

async function* observeEvents(
  stream: AnthropicMessageStream, attempt: InferenceTelemetry, snapshot: AnthropicUsageSnapshot, signal?: AbortSignal | null,
) {
  let stopped = false;

  try {
    for await (const event of stream) {
      snapshot.observe(event);
      attempt.chunk(event.type === 'content_block_delta' && event.delta.type === 'text_delta' && !!event.delta.text);
      if (event.type === 'message_stop') stopped = true;

      yield event;
    }

    if (!stopped) attempt.finish({ outcome: signal?.aborted ? 'cancelled' : 'incomplete', usage: snapshot.interrupted() });
  } catch (error) {
    attempt.fail(error, signal, snapshot.interrupted());
    throw error;
  } finally {
    if (!stopped) attempt.finish({ outcome: 'cancelled', usage: snapshot.interrupted() });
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
    const snapshot = new AnthropicUsageSnapshot(stream);

    return {
      get currentMessage() {
        return stream.currentMessage;
      },
      abort() {
        attempt.finish({ outcome: 'cancelled', usage: snapshot.interrupted() });
        stream.abort();
      },
      [Symbol.asyncIterator]: () => observeEvents(stream, attempt, snapshot, signal),
      async finalMessage() {
        try {
          const message = await stream.finalMessage();

          attempt.finish({
            usage: anthropicUsage(message.usage),
            outcome: ['end_turn', 'stop_sequence', 'tool_use'].includes(message.stop_reason ?? '') ? 'completed' : 'incomplete',
          });

          return message;
        } catch (error) {
          attempt.fail(error, signal, snapshot.interrupted());
          throw error;
        }
      },
    };
  } catch (error) {
    attempt.fail(error, signal);
    throw error;
  }
}
