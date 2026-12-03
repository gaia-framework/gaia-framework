import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { DeliveryChannel } from "../../../../domain/models/tasks/TaskDefinition.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { TaskDeliveryAttempt } from "../../../../domain/models/tasks/TaskDeliveryAttempt.js";
import CoreTypes from "../../../di/types.js";
import { TaskDeliveryAttemptDao } from "../TaskDeliveryAttemptDao.js";

@injectable()
export class KnexTaskDeliveryAttemptDao implements TaskDeliveryAttemptDao {
  private readonly terminalStatuses = ["sent", "failed", "skipped", "outcome_unknown"];
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async create(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt> {
    await this.knexClient("task_delivery_attempts").insert(attempt);
    return attempt;
  }

  async claim(attempt: TaskDeliveryAttempt, leaseToken: string, now: Date, leaseExpiresAt: Date): Promise<TaskDeliveryAttempt | null> {
    if (attempt.channel === "email") {
      await this.knexClient("task_delivery_attempts")
        .where({ taskExecutionId: attempt.taskExecutionId, channel: attempt.channel, status: "sending" })
        .andWhere(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
        .update({
          status: "outcome_unknown",
          completedAt: now,
          lastErrorCode: "lease_expired_after_delivery_started",
          errorMessage: "Email delivery acknowledgement is unknown",
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          updatedAt: now,
        });
    }

    await this.knexClient("task_delivery_attempts")
      .insert({ ...attempt, attemptCount: 0, leaseToken: null, leaseExpiresAt: null, nextAttemptAt: null, lastErrorCode: null })
      .onConflict(["taskExecutionId", "channel"])
      .ignore();
    const rows = await this.knexClient("task_delivery_attempts")
      .where({ taskExecutionId: attempt.taskExecutionId, channel: attempt.channel })
      .whereIn("status", ["pending", "claimed"])
      .andWhere(builder => builder.whereNull("nextAttemptAt").orWhere("nextAttemptAt", "<=", now))
      .andWhere(builder => builder.whereNull("leaseExpiresAt").orWhere("leaseExpiresAt", "<=", now))
      .update({
        status: "claimed",
        attemptedAt: now,
        leaseToken,
        leaseExpiresAt,
        attemptCount: this.knexClient.raw('COALESCE("attemptCount", 0) + 1'),
        updatedAt: now,
      })
      .returning("*");
    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async beginDelivery(id: string, leaseToken: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient("task_delivery_attempts")
      .where({ id, leaseToken, status: "claimed" })
      .andWhere("leaseExpiresAt", ">", now)
      .update({ status: "sending", updatedAt: now });
    return updated === 1;
  }

  async complete(id: string, leaseToken: string, status: TaskDeliveryAttempt["status"], completedAt: Date, errorMessage?: string, lastErrorCode?: string, nextAttemptAt?: Date | null): Promise<boolean> {
    const persistedCompletedAt = status === "pending" ? null : completedAt;
    const updated = await this.knexClient("task_delivery_attempts")
      .where({ id, leaseToken })
      .whereIn("status", ["claimed", "sending"])
      .update({
        status,
        completedAt: persistedCompletedAt,
        errorMessage: errorMessage ?? null,
        lastErrorCode: lastErrorCode ?? null,
        nextAttemptAt: nextAttemptAt ?? null,
        leaseToken: null,
        leaseExpiresAt: null,
        updatedAt: completedAt,
      });
    return updated === 1;
  }

  async getByExecutionAndChannel(taskExecutionId: string, channel: DeliveryChannel): Promise<TaskDeliveryAttempt | null> {
    const row = await this.knexClient("task_delivery_attempts").where({ taskExecutionId, channel }).first();
    return row ? this.fromRow(row) : null;
  }

  async update(attempt: TaskDeliveryAttempt): Promise<TaskDeliveryAttempt> {
    await this.knexClient("task_delivery_attempts").where({ id: attempt.id }).update(attempt);
    return attempt;
  }

  async listByExecution(taskExecutionId: string): Promise<TaskDeliveryAttempt[]> {
    const rows = await this.knexClient("task_delivery_attempts").where({ taskExecutionId }).orderBy("attemptedAt", "asc");
    return rows.map((row: any) => this.fromRow(row));
  }

  async deleteTerminalAttemptsOlderThan(cutoff: Date, limit: number): Promise<number> {
    if (limit <= 0) {
      return 0;
    }

    const rows = await this.knexClient("task_delivery_attempts")
      .whereIn("status", this.terminalStatuses)
      .andWhere((builder: any) => {
        builder
          .where("completedAt", "<=", cutoff)
          .orWhere((nested: any) => nested.whereNull("completedAt").andWhere("updatedAt", "<=", cutoff));
      })
      .orderBy("completedAt", "asc")
      .orderBy("updatedAt", "asc")
      .limit(limit)
      .select("id");

    const ids = rows.map((row: { id: string }) => row.id);
    if (ids.length === 0) {
      return 0;
    }

    await this.knexClient("task_delivery_attempts").whereIn("id", ids).delete();
    this.loggerService.debug("[KnexTaskDeliveryAttemptDao] Pruned task delivery attempts", { deletedCount: ids.length, ids });
    return ids.length;
  }

  private fromRow(row: any): TaskDeliveryAttempt {
    return {
      ...row,
      attemptedAt: new Date(row.attemptedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
      leaseExpiresAt: row.leaseExpiresAt ? new Date(row.leaseExpiresAt) : null,
      nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}
