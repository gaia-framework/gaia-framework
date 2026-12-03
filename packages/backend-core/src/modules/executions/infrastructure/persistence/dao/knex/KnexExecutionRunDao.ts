import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { ExecutionRunDao } from "../ExecutionRunDao.js";
import { ExecutionRun } from "../../../../domain/models/ExecutionRun.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";

@injectable()
export class KnexExecutionRunDao implements ExecutionRunDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async createRun(run: Partial<ExecutionRun>): Promise<ExecutionRun> {
    const [row] = await this.knexClient("execution_runs")
      .insert(run)
      .returning("*");
    return this.toDomain(row);
  }

  async createOrGetRun(
    run: Partial<ExecutionRun> & { idempotencyKey: string },
  ): Promise<{ run: ExecutionRun; created: boolean }> {
    const insertedRows = await this.knexClient("execution_runs")
      .insert(run)
      .onConflict("idempotencyKey")
      .ignore()
      .returning("*");
    const inserted = insertedRows[0];
    if (inserted) {
      return { run: this.toDomain(inserted), created: true };
    }

    const existing = await this.knexClient("execution_runs")
      .where({ idempotencyKey: run.idempotencyKey })
      .first();
    if (!existing) {
      throw new Error("Execution run idempotency conflict could not be recovered");
    }
    return { run: this.toDomain(existing), created: false };
  }

  async claimRunProcessing(
    id: string,
    attempts: number,
    startedAt: Date,
  ): Promise<boolean> {
    const updated = await this.knexClient("execution_runs")
      .where({ id })
      .andWhere(builder => {
        builder
          .whereIn("status", ["queued", "failed"])
          .orWhere(inner => {
            inner.where("status", "running").andWhere("attempts", "<", attempts);
          });
      })
      .update({
        status: "running",
        attempts,
        startedAt,
        updatedAt: startedAt,
        finishedAt: null,
        lastError: null,
      });
    return updated === 1;
  }

  async updateRunStatus(id: string, status: string, fields?: Partial<ExecutionRun>): Promise<void> {
    const update = { status, updatedAt: new Date(), ...fields };
    await this.knexClient("execution_runs").where({ id }).update(update);
  }

  async getRunById(id: string): Promise<ExecutionRun | null> {
    const row = await this.knexClient("execution_runs").where({ id }).first();
    return row ? this.toDomain(row) : null;
  }

  async getRunsByTrigger(triggerKind: string, triggerId: string): Promise<ExecutionRun[]> {
    const rows = await this.knexClient("execution_runs")
      .where({ triggerKind, triggerId })
      .orderBy("createdAt", "desc");
    return rows.map(this.toDomain);
  }

  async listQueuedRunsByType(type: string, limit: number): Promise<ExecutionRun[]> {
    const rows = await this.knexClient("execution_runs")
      .where({ type, status: "queued" })
      .orderBy("createdAt", "asc")
      .limit(Math.max(1, Math.min(limit, 1000)));
    return rows.map(row => this.toDomain(row));
  }

  private toDomain(row: any): ExecutionRun {
    return {
      id: row.id,
      type: row.type,
      status: row.status,
      triggerKind: row.triggerKind,
      triggerId: row.triggerId,
      queueProvider: row.queueProvider,
      queueName: row.queueName,
      queueJobId: row.queueJobId,
      idempotencyKey: row.idempotencyKey,
      attempts: row.attempts,
      lastError: row.lastError,
      metadata: row.metadata,
      createdAt: row.createdAt ? new Date(row.createdAt) : new Date(),
      updatedAt: row.updatedAt ? new Date(row.updatedAt) : new Date(),
      startedAt: row.startedAt ? new Date(row.startedAt) : undefined,
      finishedAt: row.finishedAt ? new Date(row.finishedAt) : undefined,
      processingToken: row.processingToken ?? undefined,
      processingOwnerId: row.processingOwnerId ?? undefined,
      processingLeaseExpiresAt: row.processingLeaseExpiresAt ? new Date(row.processingLeaseExpiresAt) : undefined,
    };
  }
}
