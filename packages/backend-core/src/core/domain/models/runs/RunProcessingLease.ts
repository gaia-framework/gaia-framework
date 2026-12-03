export interface RunProcessingLease {
  runId: string;
  ownerId: string;
  acquiredAt: Date;
  lastRenewedAt: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}
