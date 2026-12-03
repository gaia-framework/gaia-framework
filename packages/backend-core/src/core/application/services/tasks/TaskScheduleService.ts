import moment from "moment-timezone";
import { CronExpressionParser } from "cron-parser";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { TaskDefinition, TaskSchedule, TaskStatus } from "../../../domain/models/tasks/TaskDefinition.js";
import CoreTypes from "../../../infrastructure/di/types.js";

@injectable()
export class TaskScheduleService {
  private static readonly PAST_DUE_GRACE_MS = 15_000;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {}

  validateSchedule(schedule: TaskSchedule, now: Date = new Date()): void {
    if (!schedule.dueAt && !schedule.recurrenceRule) {
      throw new Error("Scheduled task must define either dueAt or recurrenceRule");
    }

    if (schedule.dueAt && schedule.recurrenceRule) {
      throw new Error("Scheduled task schedule must define only one of dueAt or recurrenceRule");
    }

    if (!moment.tz.zone(schedule.timezone)) {
      throw new Error(`Invalid timezone: ${schedule.timezone}`);
    }

    if (schedule.dueAt && Number.isNaN(schedule.dueAt.getTime())) {
      throw new Error("Invalid dueAt value");
    }

    if (schedule.dueAt) {
      const driftMs = now.getTime() - schedule.dueAt.getTime();

      if (driftMs > TaskScheduleService.PAST_DUE_GRACE_MS) {
        throw new Error(
          `dueAt must be in the future; received ${schedule.dueAt.toISOString()} while current time is ${now.toISOString()}`,
        );
      }

      if (driftMs > 0) {
        this.loggerService.warn("[TaskScheduleService] dueAt is slightly in the past; allowing execution within grace window", {
          dueAt: schedule.dueAt.toISOString(),
          now: now.toISOString(),
          driftMs,
          graceMs: TaskScheduleService.PAST_DUE_GRACE_MS,
        });
      }
    }

    if (schedule.recurrenceRule) {
      try {
        CronExpressionParser.parse(schedule.recurrenceRule, {
          currentDate: now,
          tz: schedule.timezone,
          strict: true,
        });
      } catch (error: any) {
        throw new Error(`Invalid recurrenceRule: ${error?.message || String(error)}`, { cause: error });
      }
    }
  }

  computeInitialNextTriggerAt(schedule: TaskSchedule, now: Date = new Date()): Date {
    this.validateSchedule(schedule, now);

    if (schedule.dueAt) {
      return schedule.dueAt;
    }

    return this.computeNextRecurrence(schedule, now);
  }

  computeNextTriggerAt(task: TaskDefinition, anchor: Date): Date | null {
    if (!task.schedule.recurrenceRule) {
      return null;
    }

    return this.computeNextRecurrence(task.schedule, anchor);
  }

  buildPostExecutionState(task: TaskDefinition, occurredAt: Date): {
    nextTriggerAt?: Date;
    status: TaskStatus;
    lastTriggeredAt: Date;
    updatedAt: Date;
  } {
    const nextTriggerAt = this.computeNextTriggerAt(task, occurredAt);
    const updatedAt = new Date();

    if (!nextTriggerAt) {
      return {
        status: "completed",
        lastTriggeredAt: occurredAt,
        updatedAt,
      };
    }

    return {
      nextTriggerAt,
      status: task.status === "paused" ? "paused" : "active",
      lastTriggeredAt: occurredAt,
      updatedAt,
    };
  }

  resolvePollLimit(): number {
    return this.configService.getOptionalNumber("scheduledTasks.maxTasksPerPoll") ?? 50;
  }

  resolvePollIntervalMs(): number {
    return this.configService.getOptionalNumber("scheduledTasks.pollIntervalMs") ?? 15_000;
  }

  resolveLeaseDurationMs(): number {
    return this.configService.getOptionalNumber("scheduledTasks.leaseDurationMs") ?? 60_000;
  }

  resolveRetentionBatchSize(): number {
    return this.configService.getOptionalNumber("maintenance.tasks.scheduledTasks.retention.batchSize") ?? 250;
  }

  resolveRetentionMaxBatches(): number {
    return this.configService.getOptionalNumber("maintenance.tasks.scheduledTasks.retention.maxBatchesPerRun") ?? 10;
  }

  private computeNextRecurrence(schedule: TaskSchedule, currentDate: Date): Date {
    if (!schedule.recurrenceRule) {
      throw new Error("Cannot compute next recurrence without recurrenceRule");
    }

    const expression = CronExpressionParser.parse(schedule.recurrenceRule, {
      currentDate,
      tz: schedule.timezone,
      strict: true,
    });

    return expression.next().toDate();
  }
}
