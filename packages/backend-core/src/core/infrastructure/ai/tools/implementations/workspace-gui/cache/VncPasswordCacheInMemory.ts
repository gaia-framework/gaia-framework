import { VncPasswordCache } from "./VncPasswordCache.js";

type Entry = { password: string, expiresAt: number };

export class VncPasswordCacheInMemory implements VncPasswordCache {
  private readonly cache = new Map<string, Entry>();

  async set(runId: string, password: string, ttlSeconds: number = 3600): Promise<void> {
    const expiresAt = Date.now() + ttlSeconds * 1000;
    this.cache.set(runId, { password, expiresAt });
  }

  async get(runId: string): Promise<string | undefined> {
    const entry = this.cache.get(runId);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(runId);
      return undefined;
    }
    return entry.password;
  }

  async delete(runId: string): Promise<void> {
    this.cache.delete(runId);
  }
}