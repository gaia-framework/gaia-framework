import { inject, injectable } from 'inversify';
import { User } from '../../domain/models/User.js';
import { UserCacheService } from '../../domain/ports/cache/UserCacheService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import UserTypes from '../di/types.js';
import { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import { LoggerService } from '../../../../core/domain/ports/services/index.js';
import { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';

const USER_CACHE_TTL_SECONDS = 3600;

@injectable()
export class RedisUserCacheService implements UserCacheService {
  constructor(
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.RedisClientManager) private readonly redisClientManager: RedisClientManager,
  ) {
  }

  async setUser(userId: string, user: User): Promise<void> {
    await this.redisClientManager.getClient().set(
      this.toRedisKey(userId),
      JSON.stringify(user),
      { EX: USER_CACHE_TTL_SECONDS }
    );
  }

  async getUser(
    userId: string,
    name?: string,
    provider = 'discord'
  ): Promise<User> {
    const cacheKey = this.toCacheKey(provider, userId);
    const cachedUser = await this.redisClientManager.getClient().get(this.toRedisKey(cacheKey));
    if (cachedUser) {
      this.loggerService.info("[RedisUserCache] External user found in cache", {
        provider,
      });
      return this.deserializeUser(cachedUser);
    }

    this.loggerService.info("[RedisUserCache] External user not found in cache", {
      provider,
    });

    const user = await this.userRepository.resolveExternalUser(
      provider,
      userId,
      name,
    );

    await this.setUser(cacheKey, user);
    this.loggerService.info("[RedisUserCache] External user added to cache", {
      provider,
    });
    return user;
  }

  private deserializeUser(serializedUser: string): User {
    const user = JSON.parse(serializedUser) as User & { createdAt: string; updatedAt: string };

    return {
      ...user,
      createdAt: new Date(user.createdAt),
      updatedAt: new Date(user.updatedAt),
    };
  }

  private toCacheKey(provider: string, providerUserId: string): string {
    return `${provider}:${providerUserId}`;
  }

  private toRedisKey(cacheKey: string): string {
    return `user-cache:${cacheKey}`;
  }
}
