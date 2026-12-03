import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { TaskExecution } from "../../../../domain/models/tasks/TaskExecution.js";
import CoreTypes from "../../../di/types.js";
import { TaskExecutionDao } from "../TaskExecutionDao.js";

@injectable()
export class KnexTaskExecutionDao implements TaskExecutionDao {
  private readonly terminalStatuses = ["completed", "failed", "cancelled", "skipped"];
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async create(execution: TaskExecution): Promise<TaskExecution> {
    const persisted = { ...execution, version: execution.version ?? 0 };
    await this.knexClient("task_executions").insert(this.toRow(persisted));
    return persisted;
  }

  async createOrGet(execution: TaskExecution): Promise<TaskExecution> {
    const rows = await this.knexClient("task_executions")
      .insert(this.toRow(execution))
      .onConflict(["taskDefinitionId", "scheduledFor"])
      .ignore()
      .returning("*");
    if (rows[0]) return this.fromRow(rows[0]);
    const existing = await this.getByTaskAndScheduledFor(
      execution.taskDefinitionId,
      execution.scheduledFor,
    );
    if (!existing) throw new Error("Scheduled task execution conflict could not be recovered");
    return existing;
  }

  async getById(executionId: string): Promise<TaskExecution | null> {
    const row = await this.knexClient("task_executions").where({ id: executionId }).first();
    return row ? this.fromRow(row) : null;
  }

  async getByTaskAndScheduledFor(taskDefinitionId: string, scheduledFor: Date): Promise<TaskExecution | null> {
    const row = await this.knexClient("task_executions")
      .where({ taskDefinitionId, scheduledFor })
      .first();

    return row ? this.fromRow(row) : null;
  }

  async getRunningByTask(taskDefinitionId: string): Promise<TaskExecution | null> {
    const row = await this.knexClient("task_executions")
      .where({ taskDefinitionId })
      .whereIn("status", ["running", "awaiting_run"])
      .orderBy("startedAt", "desc")
      .first();

    return row ? this.fromRow(row) : null;
  }

  async update(execution: TaskExecution): Promise<TaskExecution> {
    const updated = await this.tryUpdate(execution);
    if (!updated) {
      throw new Error("scheduled_task_execution_authority_conflict");
    }
    return updated;
  }

  async tryUpdate(execution: TaskExecution): Promise<TaskExecution | null> {
    const expectedVersion = execution.version ?? 0;
    const nextVersion = expectedVersion + 1;
    const row = this.toRow({ ...execution, version: nextVersion });
    const updated = await this.knexClient("task_executions")
      .where({ id: execution.id, version: expectedVersion })
      .whereNotIn("status", this.terminalStatuses)
      .update(row);
    return updated === 1 ? { ...execution, version: nextVersion } : null;
  }

  async listByTask(taskDefinitionId: string): Promise<TaskExecution[]> {
    const rows = await this.knexClient("task_executions")
      .where({ taskDefinitionId })
      .orderBy("scheduledFor", "desc");

    return rows.map((row: any) => this.fromRow(row));
  }

  async deleteTerminalExecutionsOlderThan(cutoff: Date, limit: number): Promise<number> {
    if (limit <= 0) {
      return 0;
    }

    const rows = await this.knexClient("task_executions")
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

    await this.knexClient("task_executions").whereIn("id", ids).delete();
    this.loggerService.debug("[KnexTaskExecutionDao] Pruned terminal task executions", { deletedCount: ids.length, ids });
    return ids.length;
  }

  private toRow(execution: TaskExecution): Record<string, unknown> {
    return {
      ...execution,
      deliveryChannels: JSON.stringify(execution.deliveryChannels),
    };
  }

  private fromRow(row: any): TaskExecution {
    return {
      ...row,
      deliveryChannels: this.parseJson(row.deliveryChannels),
      scheduledFor: new Date(row.scheduledFor),
      startedAt: new Date(row.startedAt),
      completedAt: row.completedAt ? new Date(row.completedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      version: Number(row.version ?? 0),
    };
  }

  private parseJson<T>(value: T | string): T {
    return typeof value === "string" ? JSON.parse(value) : value;
  }
}
