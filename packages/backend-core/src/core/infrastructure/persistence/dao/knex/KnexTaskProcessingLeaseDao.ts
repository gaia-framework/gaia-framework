import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { TaskProcessingLeaseDao } from "../TaskProcessingLeaseDao.js";

@injectable()
export class KnexTaskProcessingLeaseDao implements TaskProcessingLeaseDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async tryAcquire(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean> {
    const updated = await this.knexClient("task_processing_leases")
      .where({ taskDefinitionId })
      .andWhere((builder: any) => builder.where("expiresAt", "<=", now).orWhere({ ownerId }))
      .update({ ownerId, acquiredAt: now, lastRenewedAt: now, expiresAt, updatedAt: now });

    if (updated > 0) {
      return true;
    }

    try {
      await this.knexClient("task_processing_leases").insert({
        taskDefinitionId,
        ownerId,
        acquiredAt: now,
        lastRenewedAt: now,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      });
      return true;
    } catch (error: any) {
      if (this.isUniqueConstraintError(error)) {
        return false;
      }

      throw error;
    }
  }

  async renew(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean> {
    const updated = await this.knexClient("task_processing_leases")
      .where({ taskDefinitionId, ownerId })
      .update({ lastRenewedAt: now, expiresAt, updatedAt: now });

    return updated > 0;
  }

  async release(taskDefinitionId: string, ownerId: string): Promise<void> {
    await this.knexClient("task_processing_leases").where({ taskDefinitionId, ownerId }).delete();
  }

  async deleteExpiredLeasesOlderThan(cutoff: Date, limit: number): Promise<number> {
    if (limit <= 0) {
      return 0;
    }

    const rows = await this.knexClient("task_processing_leases")
      .where("expiresAt", "<=", cutoff)
      .orderBy("expiresAt", "asc")
      .limit(limit)
      .select("taskDefinitionId");

    const ids = rows.map((row: { taskDefinitionId: string }) => row.taskDefinitionId);
    if (ids.length === 0) {
      return 0;
    }

    await this.knexClient("task_processing_leases").whereIn("taskDefinitionId", ids).delete();
    this.loggerService.debug("[KnexTaskProcessingLeaseDao] Deleted expired scheduled task leases", { deletedCount: ids.length, ids });
    return ids.length;
  }

  private isUniqueConstraintError(error: any): boolean {
    const code = error?.cause?.code || error?.code;
    return code === "23505" || code === "SQLITE_CONSTRAINT";
  }
}
