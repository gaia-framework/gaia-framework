import type { AccountEmailChangeNotification } from '../../models/AccountEmailChangeNotification.js';

export interface AccountEmailChangeNotificationRepository {
  claimReady(input: {
    limit: number;
    now: Date;
    leaseId: string;
    leaseExpiresAt: Date;
  }): Promise<AccountEmailChangeNotification[]>;
  markSent(id: string, leaseId: string, now: Date): Promise<boolean>;
  markFailed(input: {
    id: string;
    leaseId: string;
    now: Date;
    nextAttemptAt: Date;
    terminal: boolean;
    failureCode: string;
  }): Promise<boolean>;
}
