import { inject, injectable } from "inversify";
import { randomUUID } from "node:crypto";
import type { RedisClientType } from "redis";
import { RunEvent } from "../../../domain/models/runs/RunEvent.js";
import {
  RunEventBus,
  RunEventListener,
} from "../../../domain/services/runs/RunEventBus.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import { ConfigService } from "@gaia-framework/config";
import {
  getRunStreamTerminalOutcome,
  NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  RunStreamObservabilityRecorder,
} from "../../../domain/services/runs/RunStreamObservabilityRecorder.js";

type SerializedRunEvent = Omit<RunEvent, "createdAt"> & {
  createdAt: string;
  sourceInstanceId?: string;
};

@injectable()
export class RedisRunEventBus implements RunEventBus {
  private readonly channelPrefix = "gaia:runs:events:";
  private readonly instanceId = randomUUID();
  private readonly localListeners = new Map<string, Set<RunEventListener>>();
  private readonly subscribedRuns = new Set<string>();
  private readonly subscribeInflight = new Map<string, Promise<void>>();
  private subscriberClient: RedisClientType | null = null;

  constructor(
    @inject(CoreTypes.ConfigService)
    _configService: ConfigService,
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunStreamObservabilityRecorder)
    private readonly streamObservabilityRecorder: RunStreamObservabilityRecorder = NOOP_RUN_STREAM_OBSERVABILITY_RECORDER,
  ) {}

  async publish(event: RunEvent): Promise<void> {
    const client = this.getRedisClient();
    const publishStartedAt = Date.now();

    this.dispatchEvent(event.runId, event, "local");

    const payload: SerializedRunEvent = {
      ...event,
      createdAt: event.createdAt.toISOString(),
      sourceInstanceId: this.instanceId,
    };

    await client.publish(this.getChannel(event.runId), JSON.stringify(payload));

    this.streamObservabilityRecorder.observe({
      runId: event.runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "event_bus_publish",
      transport: "redis",
      source: "local",
      durationMs: Date.now() - publishStartedAt,
    });
  }

  async subscribe(
    runId: string,
    listener: RunEventListener,
  ): Promise<() => void> {
    let listeners = this.localListeners.get(runId);

    if (!listeners) {
      listeners = new Set<RunEventListener>();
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

    this.loggerService.debug("[RedisRunEventBus] Listener subscribed", {
      runId,
      listenerCount: listeners.size,
    });

    return () => {
      void this.unsubscribe(runId, listener);
    };
  }

  private async unsubscribe(
    runId: string,
    listener: RunEventListener,
  ): Promise<void> {
    const listeners = this.localListeners.get(runId);
    if (!listeners) {
      return;
    }

    listeners.delete(listener);
    this.loggerService.debug("[RedisRunEventBus] Listener unsubscribed", {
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

      await subscriber.subscribe(channel, (message: string) => {
        this.dispatch(runId, message);
      });

      this.subscribedRuns.add(runId);

      this.loggerService.debug("[RedisRunEventBus] Redis channel subscribed", {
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

      this.loggerService.debug(
        "[RedisRunEventBus] Redis channel unsubscribed",
        {
          runId,
          channel,
        },
      );
    } finally {
      this.subscribedRuns.delete(runId);
    }
  }

  private dispatch(runId: string, message: string): void {
    let parsed: SerializedRunEvent;
    try {
      parsed = JSON.parse(message) as SerializedRunEvent;
    } catch (error: any) {
      this.loggerService.error("[RedisRunEventBus] Failed to parse event", {
        runId,
        error: error?.message || String(error),
      });
      return;
    }

    const event: RunEvent = {
      ...parsed,
      createdAt: new Date(parsed.createdAt),
    };

    if (parsed.sourceInstanceId === this.instanceId) {
      return;
    }

    this.dispatchEvent(runId, event, "redis");
    this.completeTerminalEvent(event);
  }

  private dispatchEvent(
    runId: string,
    event: RunEvent,
    source: "local" | "redis",
  ): void {
    const listeners = this.localListeners.get(runId);

    if (!listeners || listeners.size === 0) return;

    const dispatchStartedAt = Date.now();

    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error: any) {
        this.loggerService.error("[RedisRunEventBus] Listener failed", {
          runId,
          sequence: event.sequence,
          type: event.type,
          error: error?.message || String(error),
        });
      }
    }

    this.streamObservabilityRecorder.observe({
      runId,
      sequence: event.sequence,
      eventType: event.type,
      stage: "event_bus_dispatch",
      transport: "redis",
      source: source === "local" ? "local" : "remote",
      durationMs: Date.now() - dispatchStartedAt,
    });
  }

  private completeTerminalEvent(event: RunEvent): void {
    const outcome = getRunStreamTerminalOutcome(event.type);
    if (outcome) this.streamObservabilityRecorder.complete(event.runId, outcome);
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
        this.loggerService.error("[RedisRunEventBus] Subscriber client error", {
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
