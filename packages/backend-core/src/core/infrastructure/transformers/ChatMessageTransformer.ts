import { LLMInputContentItem, Message } from "../../domain/models/messages/Message.js";

/**
 * Interface for transforming chat messages.
 */
export interface ChatMessageTransformer {
  transformChatMessage(message: Message<LLMInputContentItem>): Promise<Message<LLMInputContentItem>>;
}
