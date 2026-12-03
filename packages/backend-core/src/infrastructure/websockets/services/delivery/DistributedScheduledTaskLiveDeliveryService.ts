import { randomUUID } from "node:crypto";
import { inject, injectable } from "inversify";
import type { RedisClientType } from "redis";
import { ConfigService } from "@gaia-framework/config";
import type {
  ScheduledTaskLiveDeliveryRequest,
  ScheduledTaskLiveDeliveryResult,
  ScheduledTaskLiveDeliveryService,
} from "../../../../core/domain/ports/services/scheduling/ScheduledTaskLiveDeliveryService.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import type { GaiaRuntimeProfile } from "../../../runtime/GaiaRuntimeProfile.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";

interface DeliveryRequestEnvelope {
  readonly id: string;
  readonly replyChannel: string;
  readonly targetInstanceIds: readonly string[];
  readonly request: ScheduledTaskLiveDeliveryRequest;
}

interface DeliveryReplyEnvelope {
  readonly id: string;
  readonly instanceId: string;
  readonly result: ScheduledTaskLiveDeliveryResult;
}

interface PendingDelivery {
  readonly expectedInstanceIds: Set<string>;
  readonly respondedInstanceIds: Set<string>;
  readonly results: ScheduledTaskLiveDeliveryResult[];
}

export interface DistributedScheduledTaskLiveDeliveryHost {
  start(): Promise<void>;
  stop(): Promise<void>;
  isReady(): boolean;
}

const REQUEST_CHANNEL = "gaia:scheduled-delivery:requests";
const API_INSTANCES_KEY = "gaia:scheduled-delivery:api-instances";
const REPLY_CHANNEL_PREFIX = "gaia:scheduled-delivery:replies:";

@injectable()
export class DistributedScheduledTaskLiveDeliveryService
implements ScheduledTaskLiveDeliveryService, DistributedScheduledTaskLiveDeliveryHost {
  private readonly instanceTtlMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly handledRequests = new Map<string, number>();
  private subscriberClient: RedisClientType | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    private readonly localDeliveryService: ScheduledTaskLiveDeliveryService,
    private readonly runtimeProfile: GaiaRuntimeProfile,
    configService: ConfigService,
    private readonly metricsService?: MetricsService,
  ) {
    this.instanceTtlMs = configService.getNumber("runtime.routing.ownershipTtlMs");
    this.heartbeatIntervalMs = configService.getNumber("runtime.routing.heartbeatIntervalMs");
    this.requestTimeoutMs = configService.getNumber("runtime.routing.requestTimeoutMs");
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (!this.runtimeProfile.hostsApi) {
      throw new Error("Distributed scheduled delivery can only be hosted by an API process");
    }

    const subscriber = this.createSubscriber(this.getRedisClient());

    await subscriber.connect();
    await subscriber.subscribe(REQUEST_CHANNEL, (message) => {
      void this.handleDeliveryRequest(message);
    });
    this.subscriberClient = subscriber;
    await this.refreshInstanceMembership();
    this.heartbeatTimer = setInterval(() => {
      void this.refreshInstanceMembership().catch((error: unknown) => {
        this.loggerService.warn("[DistributedScheduledTaskLiveDelivery] Membership refresh failed", {
          category: error instanceof Error ? error.name : "UnknownError",
        });
      });
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
    this.started = true;
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    const client = this.getRedisClientOrNull();
    if (client) {
      await Promise.allSettled([
        client.zRem(API_INSTANCES_KEY, this.runtimeProfile.instanceId),
        this.closeSubscriber(),
      ]);
    } else {
      await this.closeSubscriber();
    }
    this.started = false;
  }

  isReady(): boolean {
    return this.started && this.subscriberClient?.isReady === true;
  }

  async deliver(request: ScheduledTaskLiveDeliveryRequest): Promise<ScheduledTaskLiveDeliveryResult> {
    const startedAt = Date.now();
    this.metricsService?.incrementCounter("cross_pod_delivery_requests_total");
    const result = await this.deliverInternal(request);
    this.metricsService?.recordHistogram(
      "cross_pod_delivery_duration_ms",
      Date.now() - startedAt,
      {
        outcome: this.toDeliveryOutcome(result),
      },
    );
    return result;
  }

  private async deliverInternal(
    request: ScheduledTaskLiveDeliveryRequest,
  ): Promise<ScheduledTaskLiveDeliveryResult> {
    const client = this.getRedisClient();
    const targetInstanceIds = await this.getActiveApiInstanceIds(client);
    if (targetInstanceIds.length === 0) {
      return {
        delivered: false,
        skippedReason: "No active API instance is available for websocket delivery",
      };
    }

    const id = randomUUID();
    const replyChannel = `${REPLY_CHANNEL_PREFIX}${id}`;
    const subscriber = this.createSubscriber(client);
    const pending: PendingDelivery = {
      expectedInstanceIds: new Set(targetInstanceIds),
      respondedInstanceIds: new Set(),
      results: [],
    };

    try {
      await subscriber.connect();
      await subscriber.subscribe(replyChannel, (message) => {
        this.acceptReply(message, id, pending);
      });

      const envelope: DeliveryRequestEnvelope = {
        id,
        replyChannel,
        targetInstanceIds,
        request,
      };
      await client.publish(REQUEST_CHANNEL, JSON.stringify(envelope));
      await this.waitForReplies(pending);

      const delivered = pending.results.find(result => result.delivered);
      if (delivered) return delivered;
      const significant = pending.results.find(result => result.outcome === 'outcome_unknown')
        ?? pending.results.find(result => result.outcome === 'retryable_failure')
        ?? pending.results.find(result => result.outcome === 'failed');
      if (significant) return significant;
      if (pending.respondedInstanceIds.size === pending.expectedInstanceIds.size) {
        return {
          delivered: false,
          skippedReason: "No active websocket connection matched the scheduled task conversation",
        };
      }

      return {
        delivered: false,
        skippedReason: "Timed out waiting for distributed websocket delivery acknowledgement",
      };
    } finally {
      await this.closeClient(subscriber);
    }
  }

  private toDeliveryOutcome(
    result: ScheduledTaskLiveDeliveryResult,
  ): "delivered" | "disconnected" | "timed_out" {
    if (result.delivered) return "delivered";
    if (result.skippedReason?.startsWith("Timed out")) return "timed_out";
    return "disconnected";
  }

  private async handleDeliveryRequest(serialized: string): Promise<void> {
    const envelope = this.parseRequest(serialized);
    if (!envelope?.targetInstanceIds.includes(this.runtimeProfile.instanceId)) return;
    if (this.wasHandled(envelope.id)) return;

    this.rememberHandled(envelope.id);
    let result: ScheduledTaskLiveDeliveryResult;
    try {
      result = await this.localDeliveryService.deliver(this.restoreRequestDates(envelope.request));
    } catch (error) {
      this.loggerService.warn("[DistributedScheduledTaskLiveDelivery] Local delivery failed", {
        category: error instanceof Error ? error.name : "UnknownError",
      });
      result = { delivered: false, outcome: 'outcome_unknown', errorCode: 'distributed_delivery_failed' };
    }

    const reply: DeliveryReplyEnvelope = {
      id: envelope.id,
      instanceId: this.runtimeProfile.instanceId,
      result,
    };
    await this.getRedisClient().publish(envelope.replyChannel, JSON.stringify(reply));
  }

  private acceptReply(serialized: string, id: string, pending: PendingDelivery): void {
    try {
      const reply = JSON.parse(serialized) as Partial<DeliveryReplyEnvelope>;
      if (
        reply.id !== id
        || typeof reply.instanceId !== "string"
        || !pending.expectedInstanceIds.has(reply.instanceId)
        || !this.isDeliveryResult(reply.result)
      ) {
        return;
      }

      pending.respondedInstanceIds.add(reply.instanceId);
      pending.results.push(reply.result);
    } catch {
      // Ignore malformed transient replies; the bounded timeout remains authoritative.
    }
  }

  private isDeliveryResult(value: unknown): value is ScheduledTaskLiveDeliveryResult {
    if (!value || typeof value !== "object") return false;
    const result = value as Partial<ScheduledTaskLiveDeliveryResult>;
    return typeof result.delivered === "boolean"
      && (result.outcome === undefined || [
        "delivered",
        "skipped",
        "retryable_failure",
        "failed",
        "outcome_unknown",
      ].includes(result.outcome));
  }

  private waitForReplies(pending: PendingDelivery): Promise<void> {
    return new Promise((resolve) => {
      const deadline = Date.now() + this.requestTimeoutMs;
      const poll = () => {
        if (
          pending.respondedInstanceIds.size === pending.expectedInstanceIds.size
          || Date.now() >= deadline
        ) {
          resolve();
          return;
        }
        setTimeout(poll, 10).unref();
      };
      poll();
    });
  }

  private async refreshInstanceMembership(): Promise<void> {
    const client = this.getRedisClient();
    const now = Date.now();
    await Promise.all([
      client.zAdd(API_INSTANCES_KEY, {
        score: now,
        value: this.runtimeProfile.instanceId,
      }),
      client.zRemRangeByScore(API_INSTANCES_KEY, 0, now - this.instanceTtlMs),
    ]);
  }

  private async getActiveApiInstanceIds(client: RedisClientType): Promise<string[]> {
    const now = Date.now();
    await client.zRemRangeByScore(API_INSTANCES_KEY, 0, now - this.instanceTtlMs);
    return client.zRangeByScore(API_INSTANCES_KEY, now - this.instanceTtlMs, "+inf");
  }

  private parseRequest(serialized: string): DeliveryRequestEnvelope | null {
    try {
      const parsed = JSON.parse(serialized) as Partial<DeliveryRequestEnvelope>;
      if (
        typeof parsed.id !== "string"
        || typeof parsed.replyChannel !== "string"
        || !parsed.replyChannel.startsWith(REPLY_CHANNEL_PREFIX)
        || !Array.isArray(parsed.targetInstanceIds)
        || !parsed.targetInstanceIds.every((id) => typeof id === "string")
        || !parsed.request
      ) {
        return null;
      }
      return parsed as DeliveryRequestEnvelope;
    } catch {
      return null;
    }
  }

  private restoreRequestDates(
    request: ScheduledTaskLiveDeliveryRequest,
  ): ScheduledTaskLiveDeliveryRequest {
    const timestamp = request.message.timestamp;
    return {
      ...request,
      message: {
        ...request.message,
        ...(typeof timestamp === "string"
          ? { timestamp: new Date(timestamp) }
          : {}),
      },
    };
  }

  private wasHandled(id: string): boolean {
    const now = Date.now();
    for (const [requestId, expiresAt] of this.handledRequests) {
      if (expiresAt <= now) this.handledRequests.delete(requestId);
    }
    return this.handledRequests.has(id);
  }

  private rememberHandled(id: string): void {
    this.handledRequests.set(id, Date.now() + this.instanceTtlMs);
  }

  private getRedisClient(): RedisClientType {
    const client = this.getRedisClientOrNull();
    if (!client) throw new Error("Redis is not connected");
    return client;
  }

  private getRedisClientOrNull(): RedisClientType | null {
    if (!this.redisClientManager.isConnected()) return null;
    return this.redisClientManager.getClient() as RedisClientType;
  }

  private createSubscriber(client: RedisClientType): RedisClientType {
    const subscriber = client.duplicate();
    subscriber.on("error", (error: unknown) => {
      this.loggerService.warn("[DistributedScheduledTaskLiveDelivery] Redis subscriber error", {
        category: error instanceof Error ? error.name : "UnknownError",
      });
    });
    return subscriber;
  }

  private async closeSubscriber(): Promise<void> {
    const subscriber = this.subscriberClient;
    this.subscriberClient = null;
    if (!subscriber) return;
    await this.closeClient(subscriber);
  }

  private async closeClient(client: RedisClientType): Promise<void> {
    if (!client.isOpen) return;
    try {
      await client.quit();
    } catch {
      client.destroy();
    }
  }
}
