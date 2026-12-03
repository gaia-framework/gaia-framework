export interface TaskProcessingLeaseRepository {
  tryAcquire(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean>;
  renew(taskDefinitionId: string, ownerId: string, now: Date, expiresAt: Date): Promise<boolean>;
  release(taskDefinitionId: string, ownerId: string): Promise<void>;
  deleteExpiredLeasesOlderThan(cutoff: Date, limit: number): Promise<number>;
}
