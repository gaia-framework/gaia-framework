import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunProcessingLeaseService } from "../../../domain/services/runs/RunProcessingLeaseService.js";
import CoreTypes from "../../di/types.js";
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';

type InMemoryLease = {
  ownerId: string;
  expiresAt: number;
};

@injectable()
export class InMemoryRunProcessingLeaseService
  implements RunProcessingLeaseService
{
  private readonly leases = new Map<string, InMemoryLease>();

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  getLeaseDurationMs(): number {
    return (
      this.configService.getOptionalNumber("queues.registry.runs.leaseDurationMs") ??
      60_000
    );
  }

  async tryAcquire(runId: string, ownerId: string): Promise<boolean> {
    const now = Date.now();
    const existing = this.leases.get(runId);

    if (
      existing &&
      existing.ownerId !== ownerId &&
      existing.expiresAt > now
    ) {
      this.loggerService.warn("[InMemoryRunProcessingLeaseService] Failed to acquire active lease", {
        runId,
        ownerId,
        currentOwnerId: existing.ownerId,
        expiresAt: new Date(existing.expiresAt).toISOString(),
      });
      return false;
    }

    const reacquiringExpiredLease =
      !!existing && existing.ownerId !== ownerId && existing.expiresAt <= now;

    this.leases.set(runId, {
      ownerId,
      expiresAt: now + this.getLeaseDurationMs(),
    });

    this.loggerService.debug("[InMemoryRunProcessingLeaseService] Lease acquired", {
      runId,
      ownerId,
      reacquiringExpiredLease,
      expiresAt: new Date(now + this.getLeaseDurationMs()).toISOString(),
    });

    return true;
  }

  async renew(runId: string, ownerId: string): Promise<boolean> {
    const existing = this.leases.get(runId);
    const now = Date.now();

    if (!existing || existing.ownerId !== ownerId || existing.expiresAt <= now) {
      if (existing?.expiresAt !== undefined && existing.expiresAt <= now) {
        this.leases.delete(runId);
        this.loggerService.warn("[InMemoryRunProcessingLeaseService] Lease renewal failed because lease expired", {
          runId,
          ownerId,
          previousOwnerId: existing.ownerId,
          previousExpiresAt: new Date(existing.expiresAt).toISOString(),
        });
        return false;
      }

      this.loggerService.warn("[InMemoryRunProcessingLeaseService] Lease renewal failed because owner no longer matches", {
        runId,
        ownerId,
        currentOwnerId: existing?.ownerId ?? null,
      });
      return false;
    }

    existing.expiresAt = now + this.getLeaseDurationMs();
    this.leases.set(runId, existing);
    this.loggerService.debug("[InMemoryRunProcessingLeaseService] Lease renewed", {
      runId,
      ownerId,
      expiresAt: new Date(existing.expiresAt).toISOString(),
    });
    return true;
  }

  async release(runId: string, ownerId: string): Promise<void> {
    const existing = this.leases.get(runId);
    if (!existing || existing.ownerId !== ownerId) {
      this.loggerService.debug("[InMemoryRunProcessingLeaseService] Lease release skipped because owner no longer matches", {
        runId,
        ownerId,
        currentOwnerId: existing?.ownerId ?? null,
      });
      return;
    }

    this.leases.delete(runId);
    this.loggerService.debug("[InMemoryRunProcessingLeaseService] Lease released", {
      runId,
      ownerId,
    });
  }

  async getMutationAuthority(runId: string, ownerId: string): Promise<undefined> {
    const lease = this.leases.get(runId);
    if (!lease || lease.ownerId !== ownerId || lease.expiresAt <= Date.now()) throw new RunExecutionLeaseLostError();
    return undefined;
  }
}
