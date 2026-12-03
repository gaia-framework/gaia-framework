import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { AccountEmailChangeNotification } from '../../../domain/models/AccountEmailChangeNotification.js';
import type { AccountEmailChangeNotificationRepository } from '../../../domain/ports/repositories/AccountEmailChangeNotificationRepository.js';

interface NotificationRow {
  id: string;
  reservation_id: string;
  user_id: string;
  recipient_kind: 'old_email' | 'new_email';
  email: string;
  user_name: string | null;
  attempt_count: number;
  status: 'pending' | 'processing' | 'sent' | 'failed';
  lease_id: string | null;
}

@injectable()
export class AccountEmailChangeNotificationRepositoryImpl implements AccountEmailChangeNotificationRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async claimReady(input: {
    limit: number; now: Date; leaseId: string; leaseExpiresAt: Date;
  }): Promise<AccountEmailChangeNotification[]> {
    return this.knex.transaction(async trx => {
      await trx('account_email_change_notifications')
        .where({ status: 'processing' })
        .where('lease_expires_at', '<=', input.now)
        .update({ status: 'pending', lease_id: null, lease_expires_at: null, updated_at: input.now });

      let readyQuery = trx<NotificationRow>('account_email_change_notifications')
        .where({ status: 'pending' })
        .where('next_attempt_at', '<=', input.now)
        .orderBy('created_at', 'asc')
        .limit(input.limit)
        .forUpdate();
      if (this.isPostgres(trx)) readyQuery = readyQuery.skipLocked();
      const rows = await readyQuery;
      if (rows.length === 0) return [];

      const ids = rows.map(row => row.id);
      await trx('account_email_change_notifications').whereIn('id', ids).where({ status: 'pending' }).update({
        status: 'processing',
        lease_id: input.leaseId,
        lease_expires_at: input.leaseExpiresAt,
        updated_at: input.now,
      });
      const claimedRows = await trx<NotificationRow>('account_email_change_notifications')
        .whereIn('id', ids)
        .where({ status: 'processing', lease_id: input.leaseId });
      return claimedRows.map(row => ({
        id: row.id,
        reservationId: row.reservation_id,
        userId: row.user_id,
        recipient: row.recipient_kind === 'old_email' ? 'old' : 'new',
        email: row.email,
        userName: row.user_name ?? undefined,
        attemptCount: Number(row.attempt_count),
      }));
    });
  }

  async markSent(id: string, leaseId: string, now: Date): Promise<boolean> {
    return await this.knex('account_email_change_notifications')
      .where({ id, status: 'processing', lease_id: leaseId })
      .update({ status: 'sent', sent_at: now, lease_id: null, lease_expires_at: null, updated_at: now }) === 1;
  }

  async markFailed(input: {
    id: string; leaseId: string; now: Date; nextAttemptAt: Date; terminal: boolean; failureCode: string;
  }): Promise<boolean> {
    return await this.knex('account_email_change_notifications')
      .where({ id: input.id, status: 'processing', lease_id: input.leaseId })
      .update({
        status: input.terminal ? 'failed' : 'pending',
        attempt_count: this.knex.raw('attempt_count + 1'),
        next_attempt_at: input.nextAttemptAt,
        last_failure_code: input.failureCode,
        lease_id: null,
        lease_expires_at: null,
        updated_at: input.now,
      }) === 1;
  }

  private isPostgres(knex: Knex | Knex.Transaction): boolean {
    const client = String(knex.client.config.client).toLowerCase();
    return client === 'pg' || client === 'postgres' || client === 'postgresql';
  }
}
