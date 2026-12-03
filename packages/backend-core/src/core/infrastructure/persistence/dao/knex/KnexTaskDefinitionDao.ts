import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { TaskDefinition, TaskSchedule } from "../../../../domain/models/tasks/TaskDefinition.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { TaskDefinitionDao } from "../TaskDefinitionDao.js";

@injectable()
export class KnexTaskDefinitionDao implements TaskDefinitionDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async save(task: TaskDefinition): Promise<TaskDefinition> {
    const persisted = { ...task, version: task.version ?? 0 };
    await this.knexClient("task_definitions").insert(this.toRow(persisted));
    this.loggerService.info("[KnexTaskDefinitionDao] Saved scheduled task", { taskId: task.id, userId: task.userId });
    return persisted;
  }

  async update(task: TaskDefinition): Promise<TaskDefinition> {
    const updated = await this.tryUpdate(task);
    if (!updated) {
      throw new Error("scheduled_task_definition_authority_conflict");
    }
    return updated;
  }

  async tryUpdate(task: TaskDefinition): Promise<TaskDefinition | null> {
    const expectedVersion = task.version ?? 0;
    const nextVersion = expectedVersion + 1;
    const row = this.toRow({ ...task, version: nextVersion });
    const updated = await this.knexClient("task_definitions")
      .where({ id: task.id, version: expectedVersion })
      .update(row);
    return updated === 1 ? { ...task, version: nextVersion } : null;
  }

  async getById(taskId: string): Promise<TaskDefinition | null> {
    const row = await this.knexClient("task_definitions").where({ id: taskId }).first();
    return row ? this.fromRow(row) : null;
  }

  async listByUser(userId: string): Promise<TaskDefinition[]> {
    const rows = await this.knexClient("task_definitions").where({ userId }).orderBy("createdAt", "desc");
    return rows.map((row: any) => this.fromRow(row));
  }

  async listActiveTasks(limit: number, offset: number): Promise<TaskDefinition[]> {
    const rows = await this.knexClient("task_definitions")
      .where({ status: "active" })
      .orderBy("nextTriggerAt", "asc")
      .orderBy("id", "asc")
      .limit(limit)
      .offset(offset);

    return rows.map((row: any) => this.fromRow(row));
  }

  async listDueTasks(now: Date, limit: number): Promise<TaskDefinition[]> {
    const rows = await this.knexClient("task_definitions")
      .where({ status: "active" })
      .andWhere("nextTriggerAt", "<=", now)
      .orderBy("nextTriggerAt", "asc")
      .limit(limit);

    return rows.map((row: any) => this.fromRow(row));
  }

  async pause(taskId: string, updatedAt: Date): Promise<void> {
    await this.knexClient("task_definitions")
      .where({ id: taskId, status: "active" })
      .update({ status: "paused", updatedAt, lastErrorMessage: null, version: this.knexClient.raw("?? + 1", ["version"]) });
  }

  async resume(taskId: string, nextTriggerAt: Date, updatedAt: Date): Promise<void> {
    await this.knexClient("task_definitions")
      .where({ id: taskId, status: "paused" })
      .update({ status: "active", nextTriggerAt, updatedAt, lastErrorMessage: null, version: this.knexClient.raw("?? + 1", ["version"]) });
  }

  async cancel(taskId: string, updatedAt: Date): Promise<void> {
    await this.knexClient("task_definitions")
      .where({ id: taskId })
      .whereNotIn("status", ["completed", "cancelled"])
      .update({ status: "cancelled", updatedAt, version: this.knexClient.raw("?? + 1", ["version"]) });
  }

  async delete(taskId: string): Promise<void> {
    await this.knexClient("task_definitions").where({ id: taskId }).delete();
  }

  async completeOneShot(taskId: string, lastTriggeredAt: Date, updatedAt: Date): Promise<void> {
    await this.knexClient("task_definitions")
      .where({ id: taskId })
      .where({ status: "active" })
      .update({ status: "completed", lastTriggeredAt, updatedAt, version: this.knexClient.raw("?? + 1", ["version"]) });
  }

  private toRow(task: TaskDefinition): Record<string, unknown> {
    return {
      ...task,
      deliveryChannels: JSON.stringify(task.deliveryChannels),
      schedule: JSON.stringify(task.schedule),
      payload: JSON.stringify(task.payload),
    };
  }

  private fromRow(row: any): TaskDefinition {
    const schedule = this.parseJson<Omit<TaskSchedule, "dueAt"> & { dueAt?: string }>(row.schedule);

    return {
      ...row,
      deliveryChannels: this.parseJson(row.deliveryChannels),
      schedule: {
        ...schedule,
        dueAt: schedule.dueAt ? new Date(schedule.dueAt) : undefined,
      },
      payload: this.parseJson(row.payload),
      nextTriggerAt: new Date(row.nextTriggerAt),
      lastTriggeredAt: row.lastTriggeredAt ? new Date(row.lastTriggeredAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      version: Number(row.version ?? 0),
    };
  }

  private parseJson<T>(value: T | string): T {
    return typeof value === "string" ? JSON.parse(value) : value;
  }
}
