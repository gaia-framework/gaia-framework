import type Anthropic from "@anthropic-ai/sdk";
import type { Message, MessageContentInput } from "../../../../../domain/models/messages/Message.js";
import { AssistantResponseEventBuilder } from "../../../../../domain/models/messages/AssistantResponseEventBuilder.js";
import type { LLMExecutionEvent } from "../../../../../domain/models/messages/MessageEvent.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type {
  AnthropicStreamingToolLoopUpdate,
  AnthropicToolLoopUpdate,
} from "./AnthropicToolLoop.js";

interface AnthropicEventProjectionOptions {
  readonly builder: AssistantResponseEventBuilder;
  readonly convertMessage: (message: Anthropic.Messages.MessageParam) => Message<MessageContentInput>;
}

export async function* projectAnthropicStreamingToolUpdates(
  updates: AsyncIterable<AnthropicStreamingToolLoopUpdate>,
  options: AnthropicEventProjectionOptions,
): AsyncGenerator<LLMExecutionEvent> {
  let sequenceNumber = 1;

  for await (const update of updates) {
    const event = projectStreamingUpdate(update, options);

    if (!event) continue;

    yield withSequenceNumber(event, sequenceNumber++);

    if (isTerminalUpdate(update)) return;
  }

  throw new LLMResponseIncompleteError("anthropic_stream_missing_terminal_message");
}

export async function* projectAnthropicBufferedToolUpdates(
  updates: AsyncIterable<AnthropicToolLoopUpdate>,
  options: AnthropicEventProjectionOptions,
): AsyncGenerator<LLMExecutionEvent> {
  for await (const update of updates) {
    const event = projectBufferedUpdate(update, options);

    if (!event) continue;

    yield event;

    if (isTerminalUpdate(update)) return;
  }
  throw new LLMResponseIncompleteError("anthropic_tool_loop_missing_terminal_message");
}

function projectStreamingUpdate(
  update: AnthropicStreamingToolLoopUpdate,
  options: AnthropicEventProjectionOptions,
): LLMExecutionEvent | null {
  switch (update.kind) {
    case "text_delta":
      return {
        event: "message.delta",
        type: "message.delta",
        contentItemId: update.contentItemId,
        delta: update.delta,
      };
    case "reasoning_delta":
      return {
        event: "message.reasoning_text.delta",
        type: "message.reasoning_text.delta",
        contentItemId: update.contentItemId,
        delta: update.delta,
      };
    case "reasoning_done":
      return options.builder.appendReasoningText(update.text, update.contentItemId);
    case "tool_call":
      return {
        event: "tool_call",
        type: "tool_call",
        tool_name: update.toolName,
      };
    case "tool_invocation":
      return options.builder.upsertToolInvocation(update.toolInvocation);
    case "approval_required":
      return update.event;
    case "completed":
      return options.builder.completeMessage(update.finalMessage ?? options.convertMessage(update.message));
  }
}

function projectBufferedUpdate(
  update: AnthropicToolLoopUpdate,
  options: AnthropicEventProjectionOptions,
): LLMExecutionEvent | null {
  switch (update.kind) {
    case "reasoning_text":
      return options.builder.appendReasoningText(update.text);
    case "tool_invocation":
      return options.builder.upsertToolInvocation(update.toolInvocation);
    case "approval_required":
      return update.event;
    case "completed":
      return options.builder.completeMessage(update.finalMessage ?? options.convertMessage(update.message));
  }
}

function isTerminalUpdate(
  update: AnthropicStreamingToolLoopUpdate | AnthropicToolLoopUpdate,
): boolean {
  return update.kind === "approval_required" || update.kind === "completed";
}

function withSequenceNumber(
  event: LLMExecutionEvent,
  sequenceNumber: number,
): LLMExecutionEvent {
  return { ...event, sequence_number: sequenceNumber };
}
