import type Anthropic from "@anthropic-ai/sdk";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";

/** Structural SDK boundary shared by direct Anthropic and Microsoft Foundry. */
export interface AnthropicMessageStream extends AsyncIterable<Anthropic.Messages.MessageStreamEvent> {
  readonly currentMessage: Anthropic.Messages.Message | undefined;
  on?(event: "streamEvent", listener: (event: Anthropic.Messages.MessageStreamEvent) => void): unknown;
  abort(): void;
  finalMessage(): Promise<Anthropic.Messages.Message>;
}

/** The SDK can return a partially parsed input when a stream truncates a tool call. */
export class ToolBlockTracker {
  private readonly pending = new Map<number, string[]>();
  private readonly closed = new Set<number>();
  private nextIndex = 0;
  private invalid = false;

  observe(event: Anthropic.Messages.MessageStreamEvent): void {
    if (event.type === "content_block_start") {
      // The SDK appends blocks but applies deltas by index. A gap or repeat can
      // otherwise associate valid arguments with a different tool.
      if (event.index !== this.nextIndex) this.invalid = true;
      this.nextIndex++;
      if (event.content_block.type === "tool_use") this.pending.set(event.index, []);
    } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
      if (this.closed.has(event.index)) this.invalid = true;
      this.pending.get(event.index)?.push(event.delta.partial_json);
    } else if (event.type === "content_block_stop") {
      const json = this.pending.get(event.index)?.join("");
      if (json && !isCompleteJson(json)) this.invalid = true;
      if (this.pending.delete(event.index)) this.closed.add(event.index);
    }
  }

  failure(): LLMResponseIncompleteError | undefined {
    if (this.invalid) return new LLMResponseIncompleteError("anthropic_stream_invalid_tool_input");
    if (this.pending.size) return new LLMResponseIncompleteError("anthropic_stream_unfinished_tool_block");
  }
}

function isCompleteJson(json: string): boolean {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}

/** Collect buffered replies over streaming transport so large output ceilings remain supported. */
export async function collectAnthropicMessageStream(
  stream: AnthropicMessageStream,
): Promise<Anthropic.Messages.Message> {
  try {
    return await stream.finalMessage();
  } finally {
    stream.abort();
  }
}

export type AnthropicStreamTurnUpdate =
  | {
    readonly kind: "text_delta";
    readonly contentItemId: string;
    readonly delta: string;
  }
  | {
    readonly kind: "reasoning_delta";
    readonly contentItemId: string;
    readonly delta: string;
  }
  | {
    readonly kind: "reasoning_done";
    readonly contentItemId: string;
    readonly text: string;
  }
  | {
    readonly kind: "tool_call";
    readonly toolName: string;
  }
  | {
    readonly kind: "completed";
    readonly message: Anthropic.Messages.Message;
  };

interface ThinkingBlockState {
  readonly contentItemId: string;
  text: string;
}

export async function* projectAnthropicMessageStream(
  stream: AnthropicMessageStream,
  textContentItemId: string,
): AsyncGenerator<AnthropicStreamTurnUpdate> {
  const thinkingBlocks = new Map<number, ThinkingBlockState>();
  let providerMessageId: string | undefined;
  let sawMessageStart = false;
  let sawMessageStop = false;

  for await (const event of stream) {
    switch (event.type) {
      case "message_start":
        if (sawMessageStart) {
          throw new LLMResponseIncompleteError("anthropic_stream_duplicate_message_start");
        }
        sawMessageStart = true;
        providerMessageId = event.message.id;
        break;
      case "content_block_start":
        if (event.content_block.type === "thinking") {
          thinkingBlocks.set(event.index, {
            contentItemId: createReasoningContentItemId(providerMessageId, event.index),
            text: event.content_block.thinking,
          });
        } else if (event.content_block.type === "tool_use") {
          yield {
            kind: "tool_call",
            toolName: event.content_block.name,
          };
        }
        break;
      case "content_block_delta":
        if (event.delta.type === "text_delta" && event.delta.text) {
          yield {
            kind: "text_delta",
            contentItemId: textContentItemId,
            delta: event.delta.text,
          };
        } else if (event.delta.type === "thinking_delta" && event.delta.thinking) {
          const block = getThinkingBlock(thinkingBlocks, providerMessageId, event.index);
          block.text += event.delta.thinking;
          yield {
            kind: "reasoning_delta",
            contentItemId: block.contentItemId,
            delta: event.delta.thinking,
          };
        }
        // Tool JSON and thinking signatures are accumulated by the SDK. They are
        // intentionally not projected into GAIA's public event stream.
        break;
      case "content_block_stop": {
        const thinking = thinkingBlocks.get(event.index);
        if (thinking?.text.trim()) {
          yield {
            kind: "reasoning_done",
            contentItemId: thinking.contentItemId,
            text: thinking.text,
          };
        }
        break;
      }
      case "message_stop":
        sawMessageStop = true;
        break;
      case "message_delta":
        break;
      default:
        // Anthropic may add stream event types without a major SDK release.
        break;
    }
  }

  if (!sawMessageStart || !sawMessageStop) {
    throw new LLMResponseIncompleteError("anthropic_stream_missing_terminal_event");
  }

  yield {
    kind: "completed",
    message: await stream.finalMessage(),
  };
}

function getThinkingBlock(
  thinkingBlocks: Map<number, ThinkingBlockState>,
  providerMessageId: string | undefined,
  index: number,
): ThinkingBlockState {
  const existing = thinkingBlocks.get(index);
  if (existing) return existing;

  const block = {
    contentItemId: createReasoningContentItemId(providerMessageId, index),
    text: "",
  };
  thinkingBlocks.set(index, block);
  return block;
}

function createReasoningContentItemId(
  providerMessageId: string | undefined,
  index: number,
): string {
  return providerMessageId
    ? `anthropic_${providerMessageId}_reasoning_${index}`
    : `anthropic_reasoning_${index}`;
}
