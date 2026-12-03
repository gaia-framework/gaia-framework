import { inject, injectable } from "inversify";
import type { RedisClientType } from "redis";
import { UserEventSequenceGenerator } from "../../../domain/services/user-events/UserEventSequenceGenerator.js";
import CoreTypes from "../../di/types.js";
import { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";

@injectable()
export class RedisUserEventSequenceGenerator
  implements UserEventSequenceGenerator
{
  private readonly keyPrefix = "gaia:users:sequence:";
  private readonly ttlSeconds = 60 * 60 * 24;

  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
  ) {}

  async next(userId: string): Promise<number> {
    const client = this.getRedisClient();
    const nextValue = await client.incr(this.getKey(userId));
    await client.expire(this.getKey(userId), this.ttlSeconds);
    return nextValue;
  }

  private getRedisClient(): RedisClientType {
    if (!this.redisClientManager.isConnected()) {
      throw new Error("Redis is not connected");
    }

    return this.redisClientManager.getClient() as RedisClientType;
  }

  private getKey(userId: string): string {
    return `${this.keyPrefix}${userId}`;
  }
}