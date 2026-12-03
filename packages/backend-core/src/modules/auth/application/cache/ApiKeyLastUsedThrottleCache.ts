export interface ApiKeyLastUsedThrottleCache {
  wasRecentlyUpdated(apiKeyId: string): Promise<boolean>;
  markUpdated(apiKeyId: string, ttlSeconds: number): Promise<void>;
}