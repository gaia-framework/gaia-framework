import { Message } from "../../models/messages/Message.js";

export interface ConversationContextCache {
  get(userId: string, conversationId: string): Promise<Message[] | undefined>;
  set(userId: string, conversationId: string, messages: Message[]): Promise<void>;
  clear(userId: string, conversationId: string): Promise<void>;
  getAll(userId: string): Promise<Map<string, Message[]>>;
}
