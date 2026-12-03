import { inject } from "inversify";
import { RedisClientManager } from "../../../../../../../shared/cache/redis/RedisClientManager.js";
import { VncPasswordCache } from "./VncPasswordCache.js";
import CoreTypes from "../../../../../di/types.js";

export class VncPasswordCacheRedis implements VncPasswordCache {
  private readonly prefix = "vnc_password:";

  constructor(@inject(CoreTypes.RedisClientManager) private readonly redisClientManager: RedisClientManager) {}

  async set(runId: string, password: string, ttlSeconds: number = 3600): Promise<void> {
    const client = this.redisClientManager.getClient();
    await client.set(this.prefix + runId, password, { EX: ttlSeconds });
  }

  async get(runId: string): Promise<string | undefined> {
    const client = this.redisClientManager.getClient();
    const result = await client.get(this.prefix + runId);
    return result ?? undefined;
  }

  async delete(runId: string): Promise<void> {
    const client = this.redisClientManager.getClient();
    await client.del(this.prefix + runId);
  }
}