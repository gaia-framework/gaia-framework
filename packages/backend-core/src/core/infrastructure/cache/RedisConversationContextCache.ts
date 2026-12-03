import { inject, injectable } from "inversify";
import { ConversationContextCache } from "../../domain/ports/cache/ConversationContextCache.js";
import { Message } from "../../domain/models/messages/Message.js";
import { RedisClientManager } from "../../../shared/cache/redis/RedisClientManager.js";
import CoreTypes from "../di/types.js";

const CONVERSATION_TTL_SECONDS = 3600; // 1 hour

const conversationKey = (userId: string, conversationId: string) => `conversation:${userId}:${conversationId}`;
const indexKey = (userId: string) => `conversation:${userId}:index`;

@injectable()
export class RedisConversationContextCache implements ConversationContextCache {
  constructor(
    @inject(CoreTypes.RedisClientManager) private readonly redisClientManager: RedisClientManager
  ) {}

  async get(userId: string, conversationId: string): Promise<Message[] | undefined> {
    const redisClient = this.redisClientManager.getClient();
    
    const raw = await redisClient.get(conversationKey(userId, conversationId));
    return raw ? JSON.parse(raw) : undefined;
  }

  async set(userId: string, conversationId: string, messages: Message[]): Promise<void> {
    const redisClient = this.redisClientManager.getClient();

    // The expectation is that messages are already trimmed to the context limit
    // and are cached for 1 hour before expiring
    await redisClient.set(
      conversationKey(userId, conversationId),
      JSON.stringify(messages),
      { EX: CONVERSATION_TTL_SECONDS }
    );

    await redisClient.sAdd(indexKey(userId), conversationId);
    await redisClient.expire(indexKey(userId), CONVERSATION_TTL_SECONDS);
  }

  async clear(userId: string, conversationId: string): Promise<void> {
    const redisClient = this.redisClientManager.getClient();

    await redisClient.del(conversationKey(userId, conversationId));
    await redisClient.sRem(indexKey(userId), conversationId);

    const remaining = await redisClient.sCard(indexKey(userId));
    if (remaining === 0) {
      await redisClient.del(indexKey(userId));
    }
  }

  async getAll(userId: string): Promise<Map<string, Message[]>> {
    const redisClient = this.redisClientManager.getClient();
    const map = new Map<string, Message[]>();
    const conversationIds = await redisClient.sMembers(indexKey(userId)) || [];

    const rawMessages = await Promise.all(
      conversationIds.map(id => redisClient.get(conversationKey(userId, id)))
    );

    conversationIds.forEach((id, i) => {
      if (rawMessages[i]) {
        map.set(id, JSON.parse(rawMessages[i]!));
      }
    });

    return map;
  }
}