import { inject, injectable } from "inversify";
import { RedisClientManager } from "../../../../../shared/cache/redis/RedisClientManager.js";
import { RunEvent } from "../../../../domain/models/runs/RunEvent.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { RunLiveEventBuffer } from "../../../../domain/services/runs/RunLiveEventBuffer.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class RedisRunLiveEventBuffer implements RunLiveEventBuffer {
  private readonly keyPrefix = "gaia:runs:live-events:";
  private readonly ttlSeconds = 60 * 60 * 24;

  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async add(event: RunEvent): Promise<void> {
    try {
      const redisClient = this.redisClientManager.getClient();
      const key = this.getKey(event.runId);
      await redisClient.zAdd(key, [{
        score: event.sequence,
        value: JSON.stringify(event),
      }]);
      await redisClient.expire(key, this.ttlSeconds);
    } catch (error) {
      this.logUnavailable("add", error, event.runId, event.sequence);
      throw new Error("Run live event buffer is unavailable", { cause: error });
    }
  }

  async list(runId: string, afterSequence?: number): Promise<RunEvent[]> {
    try {
      const redisClient = this.redisClientManager.getClient();
      const min = afterSequence === undefined ? "-inf" : `(${afterSequence}`;
      const rawEvents = await redisClient.zRangeByScore(this.getKey(runId), min, "+inf");
      return rawEvents
        .map((value) => this.deserializeEvent(value))
        .sort((left, right) => left.sequence - right.sequence);
    } catch (error) {
      this.logUnavailable("list", error, runId);
      throw new Error("Run live event buffer is unavailable", { cause: error });
    }
  }

  async acknowledgePersisted(runId: string, upToSequence: number): Promise<void> {
    try {
      await this.redisClientManager.getClient()
        .zRemRangeByScore(this.getKey(runId), "-inf", upToSequence);
    } catch (error) {
      this.logUnavailable("acknowledge", error, runId, upToSequence);
      throw new Error("Run live event buffer is unavailable", { cause: error });
    }
  }

  async clear(runId: string): Promise<void> {
    try {
      await this.redisClientManager.getClient().del(this.getKey(runId));
    } catch (error) {
      this.logUnavailable("clear", error, runId);
      throw new Error("Run live event buffer is unavailable", { cause: error });
    }
  }

  private getKey(runId: string): string {
    return `${this.keyPrefix}${runId}`;
  }

  private logUnavailable(
    operation: "add" | "list" | "acknowledge" | "clear",
    error: unknown,
    runId: string,
    sequence?: number,
  ): void {
    this.loggerService.warn("[RedisRunLiveEventBuffer] Redis operation failed", {
      operation,
      runId,
      sequence: sequence ?? null,
      category: error instanceof Error ? error.name : "UnknownError",
    });
  }

  private deserializeEvent(value: string): RunEvent {
    const parsed = JSON.parse(value) as Omit<RunEvent, "createdAt"> & { createdAt: string };
    return {
      ...parsed,
      createdAt: new Date(parsed.createdAt),
    };
  }
}
