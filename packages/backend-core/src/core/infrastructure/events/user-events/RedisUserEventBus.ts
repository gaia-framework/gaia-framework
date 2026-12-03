import { inject, injectable } from "inversify";
import { randomUUID } from "node:crypto";
import type { RedisClientType } from "redis";
import { UserEvent } from "../../../domain/models/events/UserEvent.js";
import {
  UserEventBus,
  UserEventListener,
} from "../../../domain/services/user-events/UserEventBus.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";

type SerializedUserEvent = Omit<UserEvent, "createdAt"> & {
  createdAt: string;
  sourceInstanceId?: string;
};

@injectable()
export class RedisUserEventBus implements UserEventBus {
  private readonly channelPrefix = "gaia:users:events:";
  private readonly instanceId = randomUUID();
  private readonly localListeners = new Map<string, Set<UserEventListener>>();
  private readonly subscribedUsers = new Set<string>();
  private readonly subscribeInflight = new Map<string, Promise<void>>();
  private subscriberClient: RedisClientType | null = null;

  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async publish(event: UserEvent): Promise<void> {
    const client = this.getRedisClient();

    this.dispatchEvent(event.userId, event);

    const payload: SerializedUserEvent = {
      ...event,
      createdAt: event.createdAt.toISOString(),
      sourceInstanceId: this.instanceId,
    };

    await client.publish(this.getChannel(event.userId), JSON.stringify(payload));
  }

  async subscribe(
    userId: string,
    listener: UserEventListener,
  ): Promise<() => void> {
    let listeners = this.localListeners.get(userId);

    if (!listeners) {
      listeners = new Set<UserEventListener>();
      this.localListeners.set(userId, listeners);
    }

    listeners.add(listener);
    try {
      await this.ensureRedisSubscription(userId);
    } catch (error) {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.localListeners.delete(userId);
      }
      throw error;
    }

    return () => {
      void this.unsubscribe(userId, listener);
    };
  }

  private async unsubscribe(userId: string, listener: UserEventListener): Promise<void> {
    const listeners = this.localListeners.get(userId);
    if (!listeners) {
      return;
    }

    listeners.delete(listener);
    if (listeners.size > 0) {
      return;
    }

    this.localListeners.delete(userId);
    await this.unsubscribeRedisChannel(userId);
  }

  private async ensureRedisSubscription(userId: string): Promise<void> {
    if (this.subscribedUsers.has(userId)) {
      return;
    }

    const existing = this.subscribeInflight.get(userId);
    if (existing) {
      await existing;
      return;
    }

    const promise = (async () => {
      const subscriber = await this.getSubscriberClient();
      const channel = this.getChannel(userId);

      await subscriber.subscribe(channel, (message: string) => {
        this.dispatch(userId, message);
      });

      this.subscribedUsers.add(userId);
    })();

    this.subscribeInflight.set(userId, promise);

    try {
      await promise;
    } finally {
      this.subscribeInflight.delete(userId);
    }
  }

  private async unsubscribeRedisChannel(userId: string): Promise<void> {
    const pending = this.subscribeInflight.get(userId);
    if (pending) {
      try {
        await pending;
      } catch {
        return;
      }
    }

    if (!this.subscribedUsers.has(userId)) {
      return;
    }

    if (!this.subscriberClient?.isOpen) {
      this.subscribedUsers.delete(userId);
      return;
    }

    try {
      await this.subscriberClient.unsubscribe(this.getChannel(userId));
    } finally {
      this.subscribedUsers.delete(userId);
    }
  }

  private dispatch(userId: string, message: string): void {
    let parsed: SerializedUserEvent;
    try {
      parsed = JSON.parse(message) as SerializedUserEvent;
    } catch (error: any) {
      this.loggerService.error("[RedisUserEventBus] Failed to parse event", {
        userId,
        error: error?.message || String(error),
      });
      return;
    }

    if (parsed.sourceInstanceId === this.instanceId) {
      return;
    }

    this.dispatchEvent(userId, {
      ...parsed,
      createdAt: new Date(parsed.createdAt),
    });
  }

  private dispatchEvent(userId: string, event: UserEvent): void {
    const listeners = this.localListeners.get(userId);
    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error: any) {
        this.loggerService.error("[RedisUserEventBus] Listener failed", {
          userId,
          sequence: event.sequence,
          type: event.type,
          error: error?.message || String(error),
        });
      }
    }
  }

  async stop(): Promise<void> {
    this.localListeners.clear();
    await Promise.allSettled(this.subscribeInflight.values());
    this.subscribedUsers.clear();
    this.subscribeInflight.clear();
    await this.closeSubscriberClient();
  }

  private async closeSubscriberClient(): Promise<void> {
    const client = this.subscriberClient;
    this.subscriberClient = null;
    if (!client?.isOpen) return;
    try {
      await client.unsubscribe();
    } catch {
      // Closing the duplicate remains best-effort during shutdown.
    }
    try {
      await client.quit();
    } catch {
      client.destroy();
    }
  }

  private getRedisClient(): RedisClientType {
    if (!this.redisClientManager.isConnected()) {
      throw new Error("Redis is not connected");
    }

    return this.redisClientManager.getClient() as RedisClientType;
  }

  private async getSubscriberClient(): Promise<RedisClientType> {
    if (!this.subscriberClient) {
      const baseClient = this.getRedisClient();
      this.subscriberClient = baseClient.duplicate();

      this.subscriberClient.on("error", (error: any) => {
        this.loggerService.error("[RedisUserEventBus] Subscriber client error", {
          error: error?.message || String(error),
        });
      });
    }

    if (!this.subscriberClient.isOpen) {
      await this.subscriberClient.connect();
    }

    return this.subscriberClient;
  }

  private getChannel(userId: string): string {
    return `${this.channelPrefix}${userId}`;
  }
}
