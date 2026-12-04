import { chatCompletionUsage } from '../../../services/chat/ProviderRequestUsage.js';
import {
  ChatCompletionMessageCodec,
  ChatCompletionStreamDecoder,
  DecodedChatCompletionStreamChunk,
} from "./ChatCompletionMessageCodec.js";

export type OpenAICompatibleChatCompletionMessage =
  | {
    role: "system" | "developer" | "user";
    content: string | readonly OpenAICompatibleContentPart[];
    name?: string;
  }
  | {
    role: "assistant";
    content?: string | null;
    name?: string;
    tool_calls?: readonly OpenAICompatibleToolCall[];
  }
  | {
    role: "tool";
    content: string;
    tool_call_id: string;
  };

export type OpenAICompatibleContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: string } };

export interface OpenAICompatibleToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAICompatibleChatCompletionChunk {
  id?: string;
  object?: string;
  created?: number;
  model?: string;
  choices: readonly OpenAICompatibleChatCompletionChunkChoice[];
}

export interface OpenAICompatibleChatCompletionChunkChoice {
  index: number;
  delta: {
    content?: string | null;
    reasoning?: string | null;
    reasoning_content?: string | null;
    tool_calls?: readonly OpenAICompatibleToolCallDelta[];
  };
  finish_reason?:
    | "stop"
    | "length"
    | "tool_calls"
    | "content_filter"
    | "function_call"
    | null;
}

export interface OpenAICompatibleToolCallDelta {
  index: number;
  id?: string;
  type?: "function";
  function?: {
    name?: string;
    arguments?: string;
  };
}

export function createOpenAICompatibleMessageCodec<
  TProviderMessage,
>(options: { preserveToolCallReasoning?: boolean } = {}): ChatCompletionMessageCodec<TProviderMessage> {
  return {
    preserveToolCallReasoning: options.preserveToolCallReasoning,
    createUserMessage: (content) => ({
      role: "user",
      content,
    }) as TProviderMessage,
    createAssistantToolCallMessage: (message) => ({
      role: "assistant",
      content: message.content,
      tool_calls: message.tool_calls,
      ...(options.preserveToolCallReasoning && typeof message.reasoning === "string"
        ? { reasoning: message.reasoning } : {}),
    }) as TProviderMessage,
    createToolResultMessage: (result) => ({
      role: "tool",
      content: result.content,
      tool_call_id: result.toolCallId,
    }) as TProviderMessage,
  };
}

export function createOpenAICompatibleStreamDecoder<
  TProviderChunk,
>(): ChatCompletionStreamDecoder<TProviderChunk> {
  return {
    decode: decodeOpenAICompatibleChunk,
  };
}

function decodeOpenAICompatibleChunk(
  chunk: unknown,
): DecodedChatCompletionStreamChunk {
  const chunkRecord = asRecord(chunk);
  const usage = chunkRecord?.usage ? chatCompletionUsage(chunkRecord.usage) : undefined;
  const choices = chunkRecord?.choices;

  if (!Array.isArray(choices) || choices.length === 0) {
    return usage ? { usage } : {};
  }

  const choice = asRecord(choices[0]);
  const delta = asRecord(choice?.delta);
  const toolCalls = Array.isArray(delta?.tool_calls)
    ? delta.tool_calls.flatMap((candidate) => {
      const record = asRecord(candidate);

      if (!record || !Number.isInteger(record.index)) return [];

      const fn = asRecord(record.function);

      return [{
        index: record.index as number,
        ...(typeof record.id === "string" ? { id: record.id } : {}),
        ...(record.type === "function" ? { type: "function" as const } : {}),
        ...(fn ? {
          function: {
            ...(typeof fn.name === "string" ? { name: fn.name } : {}),
            ...(typeof fn.arguments === "string" ? { arguments: fn.arguments } : {}),
          },
        } : {}),
      }];
    })
    : undefined;

  const finishReason = readFinishReason(choice?.finish_reason);

  return {
    ...(usage ? { usage } : {}),
    ...(typeof delta?.content === "string" ? { textDelta: delta.content } : {}),
    ...(readReasoningDelta(delta) ? { reasoningDelta: readReasoningDelta(delta) } : {}),
    ...(toolCalls && toolCalls.length > 0 ? { toolCallDeltas: toolCalls } : {}),
    ...(finishReason !== undefined ? { finishReason } : {}),
  };
}

function readReasoningDelta(delta: Record<string, unknown> | undefined): string {
  const value = delta?.reasoning ?? delta?.reasoning_content;
  return typeof value === "string" ? value : "";
}

function readFinishReason(
  value: unknown,
): DecodedChatCompletionStreamChunk["finishReason"] | undefined {
  if (
    value === null
    || value === "stop"
    || value === "length"
    || value === "tool_calls"
    || value === "content_filter"
    || value === "function_call"
  ) {
    return value;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
