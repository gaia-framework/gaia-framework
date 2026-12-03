export interface RunProcessingLeaseRepository {
  tryAcquire(
    runId: string,
    ownerId: string,
    acquiredAt: Date,
    expiresAt: Date,
  ): Promise<boolean>;
  renew(
    runId: string,
    ownerId: string,
    renewedAt: Date,
    expiresAt: Date,
  ): Promise<boolean>;
  release(runId: string, ownerId: string): Promise<void>;
  deleteExpiredLeasesOlderThan(cutoff: Date, limit: number): Promise<number>;
}
