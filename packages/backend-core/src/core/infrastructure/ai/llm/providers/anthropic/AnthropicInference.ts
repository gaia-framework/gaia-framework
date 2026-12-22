import type Anthropic from '@anthropic-ai/sdk';
import { anthropicUsage } from '../../../../services/chat/ProviderRequestUsage.js';
import { startInference, type InferenceTelemetry } from '../../../../services/telemetry/InferenceTelemetry.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { ToolBlockTracker, type AnthropicMessageStream } from './AnthropicMessageStream.js';
import { prepareClaudeRequest, type ClaudeRequestOptions } from './AnthropicThinkingPolicy.js';
import { isClaude56Model } from './AnthropicModelCapabilities.js';
import { completedSchemaText } from './AnthropicStructuredOutputPolicy.js';

class AnthropicUsageSnapshot {
  private readonly counts: Partial<Anthropic.Messages.MessageDeltaUsage> = {};

  private hasTerminalUsage = false;

  constructor(
    private readonly stream: AnthropicMessageStream,
    private readonly onIncompleteUsage?: ToolExecutionContext['onModelUsage'],
  ) { }

  observe(event: Anthropic.Messages.MessageStreamEvent): void {
    if (event.type !== 'message_start' && event.type !== 'message_delta') return;

    // Only settle a reservation on a terminal delta. Earlier counts may be partial.
    if (event.type === 'message_delta' && event.delta?.stop_reason && event.usage?.output_tokens != null) {
      this.hasTerminalUsage = true;
    }
    // Delta counts are cumulative. Null fields leave the previous count unchanged.
    const usage = event.type === 'message_start' ? event.message?.usage : event.usage;
    if (usage?.output_tokens_details) this.counts.output_tokens_details = usage.output_tokens_details;
    for (const key of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'] as const) {
      const count = usage?.[key];
      if (count != null) this.counts[key] = count;
    }
  }

  interrupted() {
    return anthropicUsage(this.stream.currentMessage?.usage ?? this.counts);
  }

  async settleInterrupted(): Promise<void> {
    if (!this.hasTerminalUsage) return;
    this.hasTerminalUsage = false;
    await this.onIncompleteUsage?.(anthropicUsage(this.counts));
  }
}

async function* observeEvents(
  stream: AnthropicMessageStream, attempt: InferenceTelemetry | undefined, snapshot: AnthropicUsageSnapshot, signal?: AbortSignal | null,
) {
  let stopped = false;

  try {
    for await (const event of stream) {
      if (!stream.on) snapshot.observe(event);
      attempt?.chunk(event.type === 'content_block_delta' && event.delta.type === 'text_delta' && !!event.delta.text);
      if (event.type === 'message_stop') stopped = true;

      yield event;
    }

    if (!stopped) attempt?.finish({ outcome: signal?.aborted ? 'cancelled' : 'incomplete', usage: snapshot.interrupted() });
  } catch (error) {
    attempt?.fail(error, signal, snapshot.interrupted());
    throw error;
  } finally {
    if (!stopped) {
      attempt?.finish({ outcome: 'cancelled', usage: snapshot.interrupted() });
      await snapshot.settleInterrupted();
    }
  }
}

/** Prepare provider options and validate the request before starting an attempt. */
export function openAnthropicStream(
  model: string, client: { messages: Pick<Anthropic['messages'], 'stream'> },
  body: Anthropic.Messages.MessageStreamParams,
  options?: ClaudeRequestOptions,
  onIncompleteUsage?: ToolExecutionContext['onModelUsage'],
  baseModel?: string,
): AnthropicMessageStream {
  const [request, requestOptions] = prepareClaudeRequest(body, options, baseModel);
  const schema = isClaude56Model(baseModel ?? body.model) && body.output_config?.format?.type === 'json_schema';

  return observeAnthropic(model, () => client.messages.stream(request, requestOptions), options?.signal, onIncompleteUsage, schema);
}

function isComplete(message: Anthropic.Messages.Message, schema: boolean): boolean {
  return schema ? !!completedSchemaText(message) : ['end_turn', 'stop_sequence', 'tool_use'].includes(message.stop_reason ?? '');
}

/** Both buffered and streaming callers read the SDK's authoritative final message. */
export function observeAnthropic(
  model: string, open: () => AnthropicMessageStream, signal?: AbortSignal | null,
  onIncompleteUsage?: ToolExecutionContext['onModelUsage'], schema = false,
): AnthropicMessageStream {
  const attempt = startInference(model, 'chat', true);

  try {
    const stream = attempt ? attempt.run(open) : open();
    const snapshot = new AnthropicUsageSnapshot(stream, onIncompleteUsage);
    const tools = new ToolBlockTracker();

    // Buffered callers don't iterate events. Capture usage before the SDK clears
    // currentMessage at EOF, including when the stream loses its final message_stop.
    stream.on?.('streamEvent', event => {
      tools.observe(event);
      snapshot.observe(event);
    });

    return {
      get currentMessage() {
        return stream.currentMessage;
      },
      abort() {
        attempt?.finish({ outcome: 'cancelled', usage: snapshot.interrupted() });
        stream.abort();
      },
      [Symbol.asyncIterator]: () => observeEvents(stream, attempt, snapshot, signal),
      async finalMessage() {
        let message: Anthropic.Messages.Message;

        try {
          message = await stream.finalMessage();
        } catch (error) {
          attempt?.fail(error, signal, snapshot.interrupted());
          await snapshot.settleInterrupted();
          throw error;
        }

        // A refusal during a partial tool call must retain its non-retryable classification.
        const failure = message.stop_reason === 'tool_use' ? tools.failure() : undefined;
        const usage = anthropicUsage(message.usage);

        attempt?.finish({
          usage,
          outcome: !failure && isComplete(message, schema) ? 'completed' : 'incomplete',
        });
        if (failure) {
          await onIncompleteUsage?.(usage);
          throw failure;
        }
        return message;
      },
    };
  } catch (error) {
    attempt?.fail(error, signal);
    throw error;
  }
}
