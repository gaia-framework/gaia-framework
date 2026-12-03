import { Conversation } from "./Conversation.js";

/**
 * Represents an assistant conversation.
 */
export interface AssistantConversation extends Conversation {
  assistantId: string;
}