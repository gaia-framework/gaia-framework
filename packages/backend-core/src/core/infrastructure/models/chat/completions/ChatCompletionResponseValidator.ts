import {
  ChatCompletion,
  ChatCompletionAssistantMessage,
  ChatCompletionChoice,
  ChatCompletionUsage,
} from "./ChatCompletion.js";
import { ChatCompletionMessageToolCall } from "../messages/ChatCompletionMessage.js";

export class InvalidChatCompletionResponseError extends Error {
  constructor() {
    super("The provider returned an invalid chat completion response");
    this.name = "InvalidChatCompletionResponseError";
  }
}

export class EmptyChatCompletionResponseError extends InvalidChatCompletionResponseError {}

export type ChatContentPartsDecoder = (parts: unknown[]) => string | null;

export function validateChatCompletionResponse(
  value: unknown,
  decodeParts?: ChatContentPartsDecoder,
  { preserveToolCallReasoning = false }: { preserveToolCallReasoning?: boolean } = {},
): ChatCompletion {
  const record = requireRecord(value);
  const choicesValue = record.choices;
  if (!Array.isArray(choicesValue) || choicesValue.length === 0) {
    throw new InvalidChatCompletionResponseError();
  }

  const choices = choicesValue.map(choice => validateChoice(choice, decodeParts, preserveToolCallReasoning));
  return {
    ...(typeof record.id === "string" ? { id: record.id } : {}),
    choices,
    ...(isFiniteNumber(record.created) ? { created: record.created } : {}),
    ...(typeof record.model === "string" ? { model: record.model } : {}),
    object: "chat.completion",
    ...(record.usage === undefined || record.usage === null
      ? {}
      : { usage: validateUsage(record.usage) }),
  };
}

function validateChoice(
  value: unknown,
  decodeParts: ChatContentPartsDecoder | undefined,
  preserveReasoning: boolean,
): ChatCompletionChoice {
  const record = requireRecord(value);
  if (!Number.isInteger(record.index) || !isFinishReason(record.finish_reason)) {
    throw new InvalidChatCompletionResponseError();
  }

  return {
    finish_reason: record.finish_reason,
    index: record.index as number,
    logprobs: record.logprobs ?? null,
    message: validateMessage(record.message, record.finish_reason, decodeParts, preserveReasoning),
  };
}

function validateMessage(
  value: unknown,
  finishReason: ChatCompletionChoice["finish_reason"],
  decodeParts: ChatContentPartsDecoder | undefined,
  preserveReasoning: boolean,
): ChatCompletionAssistantMessage {
  const record = requireRecord(value);
  const content = Array.isArray(record.content) && decodeParts ? decodeParts(record.content) : record.content;
  if (record.role !== "assistant") {
    throw new InvalidChatCompletionResponseError();
  }
  if (
    content !== undefined
    && content !== null
    && typeof content !== "string"
  ) {
    throw new InvalidChatCompletionResponseError();
  }

  const textFinish = finishReason === "stop" || finishReason === "length" || finishReason === "content_filter";
  // Foundry may send an empty array and Mistral may send null when no tool was called.
  const noCalls = textFinish && (record.tool_calls === null || (Array.isArray(record.tool_calls) && record.tool_calls.length === 0));
  const toolCalls = record.tool_calls === undefined || noCalls
    ? undefined
    : validateToolCalls(record.tool_calls);
  if ((content === null || content === undefined) && !toolCalls) {
    throw new EmptyChatCompletionResponseError();
  }

  return {
    role: "assistant",
    content: typeof content === "string" ? content : null,
    ...(preserveReasoning && typeof record.reasoning === "string" ? { reasoning: record.reasoning } : {}),
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
  };
}

function validateToolCalls(value: unknown): ChatCompletionMessageToolCall[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new InvalidChatCompletionResponseError();
  }

  return value.map((candidate) => {
    const record = requireRecord(candidate);
    const fn = requireRecord(record.function);
    if (
      typeof record.id !== "string"
      || record.id.length === 0
      || record.type !== "function"
      || typeof fn.name !== "string"
      || fn.name.length === 0
      || typeof fn.arguments !== "string"
    ) {
      throw new InvalidChatCompletionResponseError();
    }
    return {
      id: record.id,
      type: "function",
      function: {
        name: fn.name,
        arguments: fn.arguments,
      },
    };
  });
}

function validateUsage(value: unknown): ChatCompletionUsage {
  const record = requireRecord(value);

  if (
    !isNonNegativeInteger(record.prompt_tokens)
    || !isNonNegativeInteger(record.completion_tokens)
    || !isNonNegativeInteger(record.total_tokens)
  ) {
    throw new InvalidChatCompletionResponseError();
  }

  return {
    prompt_tokens: record.prompt_tokens,
    completion_tokens: record.completion_tokens,
    total_tokens: record.total_tokens,
    ...(record.prompt_tokens_details === undefined || record.prompt_tokens_details === null ? {} : {
      prompt_tokens_details: validateUsageDetails(record.prompt_tokens_details, 'cached_tokens'),
    }),
    ...(record.completion_tokens_details === undefined || record.completion_tokens_details === null ? {} : {
      completion_tokens_details: validateUsageDetails(record.completion_tokens_details, 'reasoning_tokens'),
    }),
  };
}

function validateUsageDetails<K extends string>(value: unknown, key: K): Partial<Record<K, number>> {
  const detail = requireRecord(value)[key];

  if (detail === undefined) return {};

  if (!isNonNegativeInteger(detail)) throw new InvalidChatCompletionResponseError();

  return { [key]: detail } as Partial<Record<K, number>>;
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidChatCompletionResponseError();
  }

  return value as Record<string, unknown>;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isFinishReason(
  value: unknown,
): value is ChatCompletionChoice["finish_reason"] {
  return value === null
    || value === "stop"
    || value === "length"
    || value === "tool_calls"
    || value === "content_filter"
    || value === "function_call";
}
