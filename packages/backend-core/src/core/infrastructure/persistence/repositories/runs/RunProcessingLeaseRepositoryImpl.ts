import { inject, injectable } from "inversify";
import { RunProcessingLeaseRepository } from "../../../../domain/ports/repositories/runs/RunProcessingLeaseRepository.js";
import { RunProcessingLeaseDao } from "../../dao/RunProcessingLeaseDao.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class RunProcessingLeaseRepositoryImpl
  implements RunProcessingLeaseRepository
{
  constructor(
    @inject(CoreTypes.RunProcessingLeaseDao)
    private readonly runProcessingLeaseDao: RunProcessingLeaseDao,
  ) {}

  tryAcquire(
    runId: string,
    ownerId: string,
    acquiredAt: Date,
    expiresAt: Date,
  ) {
    return this.runProcessingLeaseDao.tryAcquire(
      runId,
      ownerId,
      acquiredAt,
      expiresAt,
    );
  }

  renew(runId: string, ownerId: string, renewedAt: Date, expiresAt: Date) {
    return this.runProcessingLeaseDao.renew(
      runId,
      ownerId,
      renewedAt,
      expiresAt,
    );
  }

  release(runId: string, ownerId: string) {
    return this.runProcessingLeaseDao.release(runId, ownerId);
  }

  deleteExpiredLeasesOlderThan(cutoff: Date, limit: number) {
    return this.runProcessingLeaseDao.deleteExpiredLeasesOlderThan(cutoff, limit);
  }
}
