import {
  ChatCompletionAssistantMessage,
} from "./ChatCompletion.js";

export interface ChatCompletionToolResult {
  toolCallId: string;
  toolName: string;
  content: string;
}

export interface ChatCompletionMessageCodec<TProviderMessage> {
  readonly preserveToolCallReasoning?: boolean;
  createUserMessage(content: string): TProviderMessage;
  createAssistantToolCallMessage(
    message: ChatCompletionAssistantMessage,
  ): TProviderMessage;
  createToolResultMessage(result: ChatCompletionToolResult): TProviderMessage;
}

export interface ChatCompletionToolCallDelta {
  index: number;
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface DecodedChatCompletionStreamChunk {
  usage?: import('../../../../domain/models/runs/ModelRequestUsage.js').ModelRequestUsage;
  textDelta?: string;
  reasoningDelta?: string;
  toolCallDeltas?: readonly ChatCompletionToolCallDelta[];
  finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call' | null;
}

export interface ChatCompletionStreamDecoder<TProviderChunk> {
  decode(chunk: TProviderChunk): DecodedChatCompletionStreamChunk;
}
