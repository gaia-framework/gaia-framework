import { inject, injectable } from 'inversify';
import { TTLCache } from '@isaacs/ttlcache';
import { User } from '../../domain/models/User.js';
import { UserCacheService } from '../../domain/ports/cache/UserCacheService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import UserTypes from '../di/types.js';
import { UserRepository } from '../../domain/ports/repositories/UserRepository.js';
import { LoggerService } from '../../../../core/domain/ports/services/index.js';

/**
 * Service for caching user data.
 * 
 * @remarks
 * This service uses a TTL (Time-To-Live) cache to store user data for quick retrieval.
 * If the user data is not found in the cache, it queries the database and updates the cache accordingly.
 * 
 * @example
 * ```typescript
 * const userTtlCacheService = new UserTTLCacheService(userRepository, loggerService);
 * const user = await userTtlCacheService.getUser('12345', 'John Doe', 'discord');
 * ```
 * 
 * @public
 */
@injectable()
export class UserTTLCacheService implements UserCacheService {
  private readonly userCache: TTLCache<string, User>;

  constructor(
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
    this.userCache = new TTLCache<string, User>({
      max: 50000,
      ttl: 1000 * 60 * 60 * 1, // 1 hour
    });
  }

  async setUser(userId: string, user: User): Promise<void> {
    this.userCache.set(userId, user);
  }

  async getUser(
    userId: string,
    name?: string,
    provider = "discord"
  ): Promise<User> {
    const cacheKey = this.toCacheKey(provider, userId);
    const cachedUser = this.userCache.get(cacheKey);
    if (cachedUser) {
      this.loggerService.info("[UserCache] External user found in cache", {
        provider,
      });
      return cachedUser;
    }

    this.loggerService.info("[UserCache] External user not found in cache", {
      provider,
    });

    const user = await this.userRepository.resolveExternalUser(
      provider,
      userId,
      name,
    );

    this.userCache.set(cacheKey, user);
    this.loggerService.info("[UserCache] External user added to cache", {
      provider,
    });
    return user;
  }

  private toCacheKey(provider: string, providerUserId: string): string {
    return `${provider}:${providerUserId}`;
  }
}
