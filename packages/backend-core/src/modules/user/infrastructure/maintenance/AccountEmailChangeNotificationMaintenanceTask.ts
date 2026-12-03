import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { EmailService } from '../../../../core/domain/ports/services/EmailService.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';
import type { AccountEmailChangeNotificationRepository } from '../../domain/ports/repositories/AccountEmailChangeNotificationRepository.js';
import type { EmailAddressReservationRepository } from '../../domain/ports/repositories/EmailAddressReservationRepository.js';
import UserTypes from '../di/types.js';

@injectable()
export class AccountEmailChangeNotificationMaintenanceTask implements MaintenanceTask {
  readonly name = 'users.account-email-change-notifications';
  readonly enabled = true;

  constructor(
    @inject(UserTypes.AccountEmailChangeNotificationRepository)
    private readonly notifications: AccountEmailChangeNotificationRepository,
    @inject(UserTypes.EmailAddressReservationRepository)
    private readonly reservations: EmailAddressReservationRepository,
    @inject(CoreTypes.EmailService) private readonly email: EmailService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    const expired = await this.reservations.cleanupExpired(context.now);
    const leaseId = crypto.randomUUID();
    const claimed = await this.notifications.claimReady({
      limit: 50,
      now: context.now,
      leaseId,
      leaseExpiresAt: new Date(context.now.getTime() + 5 * 60_000),
    });
    let sent = 0;
    for (const notification of claimed) {
      if (context.abortSignal?.aborted) break;
      try {
        await this.email.sendAccountEmailChangedEmail(notification.email, {
          recipient: notification.recipient,
          name: notification.userName,
        });
        if (await this.notifications.markSent(notification.id, leaseId, new Date())) sent += 1;
      } catch (error) {
        const attempts = notification.attemptCount + 1;
        const terminal = attempts >= 8;
        const delayMs = Math.min(24 * 60 * 60_000, 60_000 * 2 ** Math.min(attempts, 10));
        await this.notifications.markFailed({
          id: notification.id,
          leaseId,
          now: new Date(),
          nextAttemptAt: new Date(Date.now() + delayMs),
          terminal,
          failureCode: error instanceof Error ? error.name : 'unknown',
        });
        this.logger.warn('[AccountEmailChangeNotification] Delivery deferred', {
          notificationId: notification.id,
          terminal,
        });
      }
    }
    return {
      summary: 'Processed email reservations and account email change notifications',
      details: { expired, claimed: claimed.length, sent },
    };
  }
}
