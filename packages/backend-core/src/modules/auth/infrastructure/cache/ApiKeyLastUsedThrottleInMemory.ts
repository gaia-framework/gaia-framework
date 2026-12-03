import { injectable } from 'inversify';
import { ApiKeyLastUsedThrottleCache } from '../../application/cache/ApiKeyLastUsedThrottleCache.js';

@injectable()
export class ApiKeyLastUsedThrottleInMemory implements ApiKeyLastUsedThrottleCache {
  private readonly recentUpdates = new Map<string, number>();

  async wasRecentlyUpdated(apiKeyId: string): Promise<boolean> {
    const expiresAt = this.recentUpdates.get(apiKeyId);
    if (!expiresAt) {
      return false;
    }

    if (Date.now() >= expiresAt) {
      this.recentUpdates.delete(apiKeyId);
      return false;
    }

    return true;
  }

  async markUpdated(apiKeyId: string, ttlSeconds: number): Promise<void> {
    this.recentUpdates.set(apiKeyId, Date.now() + ttlSeconds * 1000);
  }
}