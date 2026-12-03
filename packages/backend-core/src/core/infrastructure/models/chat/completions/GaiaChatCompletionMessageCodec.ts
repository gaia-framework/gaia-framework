import {
  ChatCompletionMessage,
  ChatCompletionRoles,
  ChatCompletionToolResultMessage,
} from "../messages/ChatCompletionMessage.js";
import { BasicChatMessage } from "../messages/BasicChatMessage.js";
import { ChatCompletionMessageCodec } from "./ChatCompletionMessageCodec.js";

export type GaiaChatCompletionProviderMessage =
  | BasicChatMessage
  | ChatCompletionMessage
  | ChatCompletionToolResultMessage;

export const gaiaChatCompletionMessageCodec: ChatCompletionMessageCodec<GaiaChatCompletionProviderMessage> = {
  createUserMessage: (content) => new ChatCompletionMessage(
    content,
    ChatCompletionRoles.User,
  ),
  createAssistantToolCallMessage: (message) => new ChatCompletionMessage(
    message.content ?? "",
    ChatCompletionRoles.Assistant,
    undefined,
    message.tool_calls,
  ),
  createToolResultMessage: (result) => new ChatCompletionToolResultMessage(
    result.content,
    ChatCompletionRoles.Tool,
    result.toolName,
    result.toolCallId,
  ),
};
