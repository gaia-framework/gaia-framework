import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { RunProcessingLeaseRepository } from "../../../domain/ports/repositories/runs/RunProcessingLeaseRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { RunProcessingLeaseService } from "../../../domain/services/runs/RunProcessingLeaseService.js";
import CoreTypes from "../../di/types.js";
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';
import type { RunExecutionAuthority } from '../../../domain/models/runs/RunExecutionSettings.js';

@injectable()
export class PersistentRunProcessingLeaseService
  implements RunProcessingLeaseService
{
  readonly durable = true;

  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.RunProcessingLeaseRepository)
    private readonly runProcessingLeaseRepository: RunProcessingLeaseRepository,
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
    const acquiredAt = new Date();
    const expiresAt = new Date(acquiredAt.getTime() + this.getLeaseDurationMs());

    const acquired = await this.runProcessingLeaseRepository.tryAcquire(
      runId,
      ownerId,
      acquiredAt,
      expiresAt,
    );

    if (acquired) {
      this.loggerService.debug("[PersistentRunProcessingLeaseService] Lease acquired", {
        runId,
        ownerId,
        acquiredAt: acquiredAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
    } else {
      this.loggerService.warn("[PersistentRunProcessingLeaseService] Failed to acquire active lease", {
        runId,
        ownerId,
      });
    }

    return acquired;
  }

  async renew(runId: string, ownerId: string): Promise<boolean> {
    const renewedAt = new Date();
    const expiresAt = new Date(renewedAt.getTime() + this.getLeaseDurationMs());

    const renewed = await this.runProcessingLeaseRepository.renew(
      runId,
      ownerId,
      renewedAt,
      expiresAt,
    );

    if (renewed) {
      this.loggerService.debug("[PersistentRunProcessingLeaseService] Lease renewed", {
        runId,
        ownerId,
        renewedAt: renewedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
    } else {
      this.loggerService.warn("[PersistentRunProcessingLeaseService] Lease renewal failed", {
        runId,
        ownerId,
        renewedAt: renewedAt.toISOString(),
      });
    }

    return renewed;
  }

  async release(runId: string, ownerId: string): Promise<void> {
    await this.runProcessingLeaseRepository.release(runId, ownerId);
    this.loggerService.debug("[PersistentRunProcessingLeaseService] Lease released", {
      runId,
      ownerId,
    });
  }

  async getMutationAuthority(runId: string, ownerId: string): Promise<RunExecutionAuthority> {
    if (!await this.renew(runId, ownerId)) throw new RunExecutionLeaseLostError();
    return { runId, ownerId };
  }
}
