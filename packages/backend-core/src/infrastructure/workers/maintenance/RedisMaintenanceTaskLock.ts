import { randomUUID } from "node:crypto";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../core/domain/ports/metrics/MetricsService.js";
import type { RedisConnection } from "../../../shared/cache/redis/RedisClientManager.js";

const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const RENEW_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

export class RedisMaintenanceTaskLock {
  constructor(
    private readonly client: RedisConnection,
    private readonly keyPrefix: string,
    private readonly ttlMs: number,
    private readonly loggerService: LoggerService,
    private readonly metricsService?: MetricsService,
  ) {}

  async runWithLock<T>(
    taskName: string,
    callback: (abortSignal: AbortSignal) => Promise<T>,
  ): Promise<{ acquired: boolean; result?: T }> {
    const key = `${this.keyPrefix}:${taskName}`;
    const token = randomUUID();

    this.loggerService.debug(
      "[MaintenanceWorker] Attempting to acquire Redis maintenance lock",
      {
        taskName,
        key,
        ttlMs: this.ttlMs,
      },
    );

    const acquired = await this.client.set(key, token, {
      NX: true,
      PX: this.ttlMs,
    });

    if (acquired !== "OK") {
      this.loggerService.debug(
        "[MaintenanceWorker] Redis maintenance lock already held",
        {
          taskName,
          key,
        },
      );
      return { acquired: false };
    }

    this.loggerService.debug(
      "[MaintenanceWorker] Redis maintenance lock acquired",
      {
        taskName,
        key,
        ttlMs: this.ttlMs,
      },
    );

    const abortController = new AbortController();
    let renewalInFlight: Promise<void> | undefined;
    const renewalIntervalMs = Math.max(250, Math.floor(this.ttlMs / 3));
    const renew = async () => {
      try {
        const renewed = await this.evaluate(RENEW_LOCK_SCRIPT, {
          keys: [key],
          arguments: [token, String(this.ttlMs)],
        });
        if (Number(renewed) !== 1) {
          this.metricsService?.incrementCounter(
            "maintenance_lock_renewal_total",
            1,
            { outcome: "lost" },
          );
          abortController.abort(new Error("Maintenance lock ownership was lost"));
        } else {
          this.metricsService?.incrementCounter(
            "maintenance_lock_renewal_total",
            1,
            { outcome: "succeeded" },
          );
        }
      } catch {
        this.metricsService?.incrementCounter(
          "maintenance_lock_renewal_total",
          1,
          { outcome: "failed" },
        );
        abortController.abort(
          new Error("Maintenance lock renewal could not be confirmed"),
        );
      }
    };
    const renewalTimer = setInterval(() => {
      renewalInFlight ??= renew().finally(() => {
        renewalInFlight = undefined;
      });
    }, renewalIntervalMs);

    try {
      return {
        acquired: true,
        result: await callback(abortController.signal),
      };
    } finally {
      clearInterval(renewalTimer);
      await renewalInFlight;
      await this.release(key, token);
    }
  }

  private async release(key: string, token: string): Promise<void> {
    try {
      await this.evaluate(RELEASE_LOCK_SCRIPT, {
        keys: [key],
        arguments: [token],
      });

      this.loggerService.debug(
        "[MaintenanceWorker] Released Redis maintenance lock",
        {
          key,
        },
      );
    } catch (error: unknown) {
      this.loggerService.error(
        "[MaintenanceWorker] Failed to release Redis maintenance lock",
        {
          key,
          reason: error instanceof Error ? error.name : "UnknownError",
        },
      );
    }
  }

  private evaluate(
    script: string,
    options: {
      keys: string[];
      arguments: string[];
    },
  ): Promise<unknown> {
    const client = this.client as RedisConnection & {
      eval(
        source: string,
        input: {
          keys: string[];
          arguments: string[];
        },
      ): Promise<unknown>;
    };
    return client.eval(script, options);
  }
}
