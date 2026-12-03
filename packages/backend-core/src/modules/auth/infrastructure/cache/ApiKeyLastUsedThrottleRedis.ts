import { inject, injectable } from 'inversify';
import { ApiKeyLastUsedThrottleCache } from '../../application/cache/ApiKeyLastUsedThrottleCache.js';
import { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';

@injectable()
export class ApiKeyLastUsedThrottleRedis implements ApiKeyLastUsedThrottleCache {
  constructor(
    @inject(CoreTypes.RedisClientManager) private readonly redisClientManager: RedisClientManager,
  ) {
  }

  async wasRecentlyUpdated(apiKeyId: string): Promise<boolean> {
    const result = await this.redisClientManager.getClient().get(this.toRedisKey(apiKeyId));
    return !!result;
  }

  async markUpdated(apiKeyId: string, ttlSeconds: number): Promise<void> {
    await this.redisClientManager.getClient().set(this.toRedisKey(apiKeyId), '1', { EX: ttlSeconds });
  }

  private toRedisKey(apiKeyId: string): string {
    return `apikey:lastused:${apiKeyId}`;
  }
}