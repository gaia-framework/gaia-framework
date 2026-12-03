import type { Store } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import type { ConfigService } from "@gaia-framework/config";
import type { RedisClientManager } from "../../../shared/cache/redis/RedisClientManager.js";
import type { RateLimitStoreFactory } from "../../../shared/http/RateLimitStoreFactory.js";

export class RedisRateLimitStoreFactory implements RateLimitStoreFactory {
  constructor(
    private readonly redisClientManager: RedisClientManager,
    private readonly configService: ConfigService,
  ) {}

  create(namespace: string): Store {
    if (!this.redisClientManager.isConnected()) {
      throw new Error(
        `Redis-backed rate limiter '${namespace}' requires an active Redis connection`,
      );
    }

    const redisClient = this.redisClientManager.getClient();
    const prefix = `gaia:rate-limit:${namespace}:`;
    if (this.configService.getString("cache.redis.mode") === "cluster") {
      return new RedisStore({
        prefix,
        sendCommandCluster: async ({ key, isReadOnly, command }) => {
          const clusterClient = redisClient as unknown as {
            sendCommand(
              firstKey: string | undefined,
              readonly: boolean,
              args: string[],
            ): Promise<boolean | number | string | Array<boolean | number | string>>;
          };
          return clusterClient.sendCommand(key, isReadOnly, command);
        },
      });
    }

    return new RedisStore({
      prefix,
      sendCommand: async (...args: string[]) => {
        const client = redisClient as unknown as {
          sendCommand(
            command: string[],
          ): Promise<boolean | number | string | Array<boolean | number | string>>;
        };
        return client.sendCommand(args);
      },
    });
  }
}
