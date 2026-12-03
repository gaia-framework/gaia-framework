import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import {
  ResolveRunDispatchInput,
  RunDispatchClass,
  RunDispatchTarget,
  RunSchedulingPolicy,
  RunWorkerQueueConfig,
} from "../../../domain/services/runs/RunSchedulingPolicy.js";
import CoreTypes from "../../di/types.js";

interface QueueSchedulingConfig {
  enabled: boolean;
  queueName: string;
  queuePrefix: string;
  concurrency: number;
  priority?: number;
}

@injectable()
export class ConfigDrivenRunSchedulingPolicy implements RunSchedulingPolicy {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
  ) {}

  resolveDispatch(input?: ResolveRunDispatchInput): RunDispatchTarget {
    const dispatchClass = input?.dispatchClass ?? "interactive";
    const config = this.getQueueConfig(dispatchClass);

    return {
      dispatchClass,
      queueName: config.queueName,
      queuePrefix: config.queuePrefix,
      priority: this.resolvePriority(dispatchClass, input?.queuedAt, config.priority),
    };
  }

  listWorkerQueues(): RunWorkerQueueConfig[] {
    return (["interactive", "recovery"] as RunDispatchClass[])
      .map((dispatchClass) => {
        const config = this.getQueueConfig(dispatchClass);
        return {
          dispatchClass,
          enabled: config.enabled,
          queueName: config.queueName,
          queuePrefix: config.queuePrefix,
          concurrency: config.concurrency,
          priority: config.priority,
        } satisfies RunWorkerQueueConfig;
      })
      .filter((config) => config.enabled && config.concurrency > 0);
  }

  private getQueueConfig(dispatchClass: RunDispatchClass): QueueSchedulingConfig {
    const queueName =
      this.configService.getOptionalString(
        `queues.registry.runs.scheduling.${dispatchClass}.queueName`,
      ) || this.getLegacyQueueName(dispatchClass);

    const queuePrefix =
      this.configService.getOptionalString(
        `queues.registry.runs.scheduling.${dispatchClass}.bullmq.prefix`,
      ) || this.getLegacyQueuePrefix(dispatchClass, queueName);

    const configuredConcurrency =
      this.configService.getOptionalNumber(
        `queues.registry.runs.scheduling.${dispatchClass}.concurrency`,
      ) ?? this.getLegacyConcurrency(dispatchClass);

    const enabled =
      this.configService.getOptionalBoolean(
        `queues.registry.runs.scheduling.${dispatchClass}.enabled`,
      ) ?? true;

    const priority = this.configService.getOptionalNumber(
      `queues.registry.runs.scheduling.${dispatchClass}.priority`,
    );

    return {
      enabled,
      queueName,
      queuePrefix,
      concurrency: Math.max(1, Math.floor(configuredConcurrency)),
      priority,
    };
  }

  private getLegacyQueueName(dispatchClass: RunDispatchClass): string {
    const interactiveQueueName =
      this.configService.getOptionalString("queues.registry.runs.queueName") ||
      "run-jobs";

    if (dispatchClass === "interactive") {
      return interactiveQueueName;
    }

    return (
      this.configService.getOptionalString("queues.registry.runs.recovery.queueName") ||
      `${interactiveQueueName}-recovery`
    );
  }

  private getLegacyQueuePrefix(
    dispatchClass: RunDispatchClass,
    queueName: string,
  ): string {
    if (dispatchClass === "interactive") {
      return (
        this.configService.getOptionalString("queues.registry.runs.bullmq.prefix") ||
        `bull:{${queueName}}`
      );
    }

    return (
      this.configService.getOptionalString(
        "queues.registry.runs.recovery.bullmq.prefix",
      ) || `bull:{${queueName}}`
    );
  }

  private getLegacyConcurrency(dispatchClass: RunDispatchClass): number {
    if (dispatchClass === "interactive") {
      return this.configService.getOptionalNumber("queues.registry.runs.concurrency") ?? 1;
    }

    return this.configService.getOptionalNumber(
      "queues.registry.runs.recovery.concurrency",
    ) ?? 1;
  }

  private resolvePriority(
    dispatchClass: RunDispatchClass,
    queuedAt: Date | undefined,
    configuredPriority?: number,
  ): number | undefined {
    const basePriority = configuredPriority;
    if (dispatchClass !== "recovery" || basePriority === undefined) {
      return basePriority;
    }

    const agingEnabled =
      this.configService.getOptionalBoolean(
        "queues.registry.runs.scheduling.recovery.aging.enabled",
      ) ?? false;

    if (!agingEnabled || !queuedAt) {
      return basePriority;
    }

    const intervalMs =
      this.configService.getOptionalNumber(
        "queues.registry.runs.scheduling.recovery.aging.intervalMs",
      ) ?? 30_000;
    const maxBoost =
      this.configService.getOptionalNumber(
        "queues.registry.runs.scheduling.recovery.aging.maxBoost",
      ) ?? 0;

    if (intervalMs <= 0 || maxBoost <= 0) {
      return basePriority;
    }

    const ageMs = Math.max(0, Date.now() - queuedAt.getTime());
    const boost = Math.min(maxBoost, Math.floor(ageMs / intervalMs));

    return Math.max(1, basePriority - boost);
  }
}