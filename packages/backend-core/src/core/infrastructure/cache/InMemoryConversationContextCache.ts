import { injectable } from "inversify";
import { ConversationContextCache } from "../../domain/ports/cache/ConversationContextCache.js";
import { Message } from "../../domain/models/messages/Message.js";

@injectable()
export class InMemoryConversationContextCache implements ConversationContextCache {
  private readonly userConversations = new Map<string, Map<string, Message[]>>();

  async get(userId: string, conversationId: string): Promise<Message[] | undefined> {
    return this.userConversations.get(userId)?.get(conversationId);
  }

  async set(userId: string, conversationId: string, messages: Message[]): Promise<void> {
    let userMap = this.userConversations.get(userId);
    if (!userMap) {
      userMap = new Map();
      this.userConversations.set(userId, userMap);
    }
    userMap.set(conversationId, messages);
  }

  async clear(userId: string, conversationId: string): Promise<void> {
    this.userConversations.get(userId)?.delete(conversationId);
  }

  async getAll(userId: string): Promise<Map<string, Message[]>> {
    return this.userConversations.get(userId) ?? new Map();
  }
}