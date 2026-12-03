export interface WebhookDelivery {
  id: string;
  provider: string;
  externalId: string;
  event: string;
  status: string;
  receivedAt: Date;
  processedAt?: Date;
  lastError?: string;
  attempts: number;
  payload?: any;
  payloadRef?: string;
  metadata?: any;
  processingToken?: string;
  processingOwnerId?: string;
  processingLeaseExpiresAt?: Date;
}
