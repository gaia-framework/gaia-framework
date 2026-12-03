import { inject, injectable } from "inversify";
import type { RedisClientType } from "redis";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  RunCancellationBus,
  RunCancellationListener,
} from "../../../domain/services/runs/RunCancellationBus.js";
import { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class RedisRunCancellationBus implements RunCancellationBus {
  private readonly channelPrefix = "gaia:runs:cancellation:";
  private readonly localListeners = new Map<string, Set<RunCancellationListener>>();
  private readonly subscribedRuns = new Set<string>();
  private readonly subscribeInflight = new Map<string, Promise<void>>();
  private subscriberClient: RedisClientType | null = null;

  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async publish(runId: string): Promise<void> {
    const client = this.getRedisClient();
    const subscriberCount = await client.publish(this.getChannel(runId), runId);

    this.loggerService.debug("[RedisRunCancellationBus] Published cancellation", {
      runId,
      redisSubscriberCount: subscriberCount,
    });
  }

  async subscribe(
    runId: string,
    listener: RunCancellationListener,
  ): Promise<() => void> {
    let listeners = this.localListeners.get(runId);

    if (!listeners) {
      listeners = new Set<RunCancellationListener>();
      this.localListeners.set(runId, listeners);
    }

    listeners.add(listener);

    try {
      await this.ensureRedisSubscription(runId);
    } catch (error) {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.localListeners.delete(runId);
      }
      throw error;
    }

    this.loggerService.debug("[RedisRunCancellationBus] Listener subscribed", {
      runId,
      listenerCount: listeners.size,
    });

    return () => {
      void this.unsubscribe(runId, listener);
    };
  }

  private async unsubscribe(
    runId: string,
    listener: RunCancellationListener,
  ): Promise<void> {
    const listeners = this.localListeners.get(runId);
    if (!listeners) {
      return;
    }

    listeners.delete(listener);

    this.loggerService.debug("[RedisRunCancellationBus] Listener unsubscribed", {
      runId,
      listenerCount: listeners.size,
    });

    if (listeners.size > 0) {
      return;
    }

    this.localListeners.delete(runId);
    await this.unsubscribeRedisChannel(runId);
  }

  private async ensureRedisSubscription(runId: string): Promise<void> {
    if (this.subscribedRuns.has(runId)) {
      return;
    }

    const existing = this.subscribeInflight.get(runId);
    if (existing) {
      await existing;
      return;
    }

    const promise = (async () => {
      const subscriber = await this.getSubscriberClient();
      const channel = this.getChannel(runId);

      await subscriber.subscribe(channel, () => {
        this.dispatch(runId);
      });

      this.subscribedRuns.add(runId);

      this.loggerService.debug("[RedisRunCancellationBus] Redis channel subscribed", {
        runId,
        channel,
      });
    })();

    this.subscribeInflight.set(runId, promise);

    try {
      await promise;
    } finally {
      this.subscribeInflight.delete(runId);
    }
  }

  private async unsubscribeRedisChannel(runId: string): Promise<void> {
    const pending = this.subscribeInflight.get(runId);
    if (pending) {
      try {
        await pending;
      } catch {
        return;
      }
    }

    if (!this.subscribedRuns.has(runId)) {
      return;
    }

    if (!this.subscriberClient?.isOpen) {
      this.subscribedRuns.delete(runId);
      return;
    }

    const channel = this.getChannel(runId);

    try {
      await this.subscriberClient.unsubscribe(channel);
      this.loggerService.debug("[RedisRunCancellationBus] Redis channel unsubscribed", {
        runId,
        channel,
      });
    } finally {
      this.subscribedRuns.delete(runId);
    }
  }

  private dispatch(runId: string): void {
    const listeners = this.localListeners.get(runId);
    const listenerCount = listeners?.size || 0;

    if (!listeners || listeners.size === 0) {
      return;
    }

    this.loggerService.debug("[RedisRunCancellationBus] Dispatching cancellation", {
      runId,
      listenerCount,
    });

    for (const listener of listeners) {
      try {
        listener();
      } catch (error: any) {
        this.loggerService.error("[RedisRunCancellationBus] Cancellation listener failed", {
          runId,
          error: error?.message || String(error),
        });
      }
    }
  }

  async stop(): Promise<void> {
    this.localListeners.clear();
    await Promise.allSettled(this.subscribeInflight.values());
    this.subscribedRuns.clear();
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
        this.loggerService.error("[RedisRunCancellationBus] Subscriber client error", {
          error: error?.message || String(error),
        });
      });
    }

    if (!this.subscriberClient.isOpen) {
      await this.subscriberClient.connect();
    }

    return this.subscriberClient;
  }

  private getChannel(runId: string): string {
    return `${this.channelPrefix}${runId}`;
  }
}
