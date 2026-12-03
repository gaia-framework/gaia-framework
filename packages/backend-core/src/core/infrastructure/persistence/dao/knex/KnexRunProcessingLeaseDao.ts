import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { RunProcessingLeaseDao } from "../RunProcessingLeaseDao.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class KnexRunProcessingLeaseDao implements RunProcessingLeaseDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async tryAcquire(
    runId: string,
    ownerId: string,
    acquiredAt: Date,
    expiresAt: Date,
  ): Promise<boolean> {
    return this.knexClient.transaction(async (trx) => {
      this.loggerService.debug("[KnexRunProcessingLeaseDao] Attempting lease acquisition", {
        runId,
        ownerId,
        acquiredAt: acquiredAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });

      const updated = await trx("run_processing_leases")
        .where({ runId })
        .andWhere((builder) => {
          builder.where({ ownerId }).orWhere("expiresAt", "<=", acquiredAt);
        })
        .update({
          ownerId,
          acquiredAt,
          lastRenewedAt: acquiredAt,
          expiresAt,
          updatedAt: acquiredAt,
        });

      if (updated > 0) {
        this.loggerService.debug("[KnexRunProcessingLeaseDao] Lease acquired via update", {
          runId,
          ownerId,
        });
        return true;
      }

      try {
        await trx("run_processing_leases").insert({
          runId,
          ownerId,
          acquiredAt,
          lastRenewedAt: acquiredAt,
          expiresAt,
          createdAt: acquiredAt,
          updatedAt: acquiredAt,
        });
        this.loggerService.debug("[KnexRunProcessingLeaseDao] Lease acquired via insert", {
          runId,
          ownerId,
        });
        return true;
      } catch (error: unknown) {
        if (this.isUniqueConstraintError(error)) {
          this.loggerService.debug("[KnexRunProcessingLeaseDao] Lease acquisition lost due to concurrent owner", {
            runId,
            ownerId,
          });
          return false;
        }

        throw error;
      }
    });
  }

  async renew(
    runId: string,
    ownerId: string,
    renewedAt: Date,
    expiresAt: Date,
  ): Promise<boolean> {
    const updated = await this.knexClient("run_processing_leases")
      .where({ runId, ownerId })
      .andWhere("expiresAt", ">", renewedAt)
      .update({
        lastRenewedAt: renewedAt,
        expiresAt,
        updatedAt: renewedAt,
      });

    this.loggerService.debug("[KnexRunProcessingLeaseDao] Lease renewal checked", {
      runId,
      ownerId,
      renewedAt: renewedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      renewed: updated > 0,
    });

    return updated > 0;
  }

  async release(runId: string, ownerId: string): Promise<void> {
    const deleted = await this.knexClient("run_processing_leases")
      .where({ runId, ownerId })
      .delete();

    this.loggerService.debug("[KnexRunProcessingLeaseDao] Lease release checked", {
      runId,
      ownerId,
      released: deleted > 0,
    });
  }

  async deleteExpiredLeasesOlderThan(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) {
      this.loggerService.debug("[KnexRunProcessingLeaseDao] Skipping expired lease prune because limit is non-positive", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    const rows = await this.knexClient("run_processing_leases")
      .where("expiresAt", "<=", cutoff)
      .orderBy("expiresAt", "asc")
      .limit(limit)
      .select("runId");

    const runIds = rows.map((row: { runId: string }) => row.runId);

    if (runIds.length === 0) {
      this.loggerService.debug("[KnexRunProcessingLeaseDao] No expired leases eligible for pruning", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    await this.knexClient("run_processing_leases")
      .whereIn("runId", runIds)
      .andWhere("expiresAt", "<=", cutoff)
      .delete();

    this.loggerService.debug("[KnexRunProcessingLeaseDao] Pruned expired leases", {
      cutoff: cutoff.toISOString(),
      limit,
      deletedCount: runIds.length,
      runIds,
    });

    return runIds.length;
  }

  private isUniqueConstraintError(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)) return false;
    if (error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
      || error.code === 'SQLITE_CONSTRAINT_UNIQUE') return true;

    return error.code === 'SQLITE_CONSTRAINT' && 'message' in error
      && typeof error.message === 'string' && /(?:UNIQUE|PRIMARY KEY) constraint failed/i.test(error.message);
  }
}
