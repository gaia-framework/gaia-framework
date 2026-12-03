export interface ExecutionRun {
  id: string;
  type: string;
  status: string;
  triggerKind?: string;
  triggerId?: string;
  queueProvider?: string;
  queueName?: string;
  queueJobId?: string;
  idempotencyKey?: string;
  attempts: number;
  lastError?: string;
  metadata?: any;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  processingToken?: string;
  processingOwnerId?: string;
  processingLeaseExpiresAt?: Date;
}
