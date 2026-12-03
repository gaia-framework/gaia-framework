import { BasicChatMessage, BasicChatMessageContent } from "./messages/BasicChatMessage.js";
import { ChatCompletionMessage, ChatCompletionMessageContent } from "./messages/ChatCompletionMessage.js";

/**
 * Represents a chat message used in transient chat workflows.
 * 
 * Acts as a union type for various chat message implementations, supporting 
 * real-time processing in conversations and AI-driven interactions.
 */
export type ChatMessage =
  | BasicChatMessage
  | ChatCompletionMessage;

export type ChatMessageContent =
  | BasicChatMessageContent
  | ChatCompletionMessageContent;