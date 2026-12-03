import { createClient, createCluster, RedisClusterType } from 'redis';
import { ConfigService } from '@gaia-framework/config';
import { RedisClientManager, RedisConnection } from '../../shared/cache/redis/RedisClientManager.js';
import { inject } from 'inversify';
import CoreTypes from '../../core/infrastructure/di/types.js';
import { LoggerService } from '../../core/domain/ports/services/LoggerService.js';

export class RedisClientManagerImpl implements RedisClientManager {
  private client: RedisConnection | null = null;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) { }

  /**
   * Returns the already-connected Redis client.
   * Throws if not connected.
   */
  public getClient(): RedisConnection {
    if (!this.client) throw new Error("Redis client is not connected. Call connect() first.");
    return this.client;
  }

  /**
   * Connects and initializes the singleton Redis client.
   * Throws if config is missing required values.
   */
  public async connect(): Promise<void> {
    if (!this.configService.getBoolean("cache.redis.enabled")) {
      this.loggerService.info("Redis is disabled by configuration. Using in-memory cache instead.");
      return;
    }

    this.loggerService.info("Connecting to Redis...");

    const url = this.configService.getString("cache.redis.url");
    if (!url) throw new Error("Redis URL is not set in config (cache.redis.url)");

    const password = this.configService.getOptionalString("cache.redis.password");
    const mode = this.configService.getOptionalString("cache.redis.mode") ?? 'standalone';
    const servername = this.configService.getOptionalString('cache.redis.servername');
    const nodeEnv = this.configService.getString("nodeEnv");
    const isTls = url.startsWith('rediss://');
    const socket = isTls
      ? (servername ? { tls: true as const, servername } : { tls: true as const })
      : undefined;

    if ((!password || password === "") && nodeEnv === "production") {
      this.loggerService.warn("WARNING: Connecting to Redis in production without a password. This is a security risk.");
    }

    if (this.client) return;

    if (mode === 'cluster') {
      this.client = createCluster({
        rootNodes: [{ url }],
        defaults: {
          ...(password ? { password } : {}),
          ...(socket ? { socket } : {}),
        },
      }) as RedisClusterType;
    } else {
      this.client = createClient({
        url,
        ...(password ? { password } : {}),
        ...(socket ? { socket } : {}),
      });
    }

    this.client.on('error', (err) => {
      this.loggerService.error(`Redis client error: ${JSON.stringify(err)}`);
    });
    await this.client.connect();
    this.loggerService.info(`Connected to Redis (${mode}).`);
  }

  /**
   * Disconnects and resets the singleton client.
   */
  public async disconnect(): Promise<void> {
    if (this.client) {
      await (this.client).quit();
      this.client = null;
    }
  }

  /**
   * Returns true if the client is connected.
   */
  public isConnected(): boolean {
    return this.client?.isReady === true;
  }
}
