import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import crypto from 'node:crypto';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import type { DatabaseTransactionContext } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';
import { getKnexTransaction } from '../../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';
import type {
  EmailAddressConfirmationResult,
  EmailAddressReservation,
  EmailAddressReservationPurpose,
} from '../../../domain/models/EmailAddressReservation.js';
import type { EmailAddressReservationRepository } from '../../../domain/ports/repositories/EmailAddressReservationRepository.js';

interface ReservationRow {
  id: string;
  user_id: string;
  purpose: EmailAddressReservationPurpose;
  email: string;
  previous_email: string | null;
  expected_user_state_version: number;
  initiating_session_id: string | null;
  token_hash: string;
  resend_count: number;
  resend_available_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
  expires_at: Date | string;
  status: EmailAddressReservation['status'];
  consumed_at: Date | string | null;
  cancelled_at: Date | string | null;
}

interface ConfirmationUserRow {
  id: string;
  email: string | null;
  name: string | null;
  status: string;
  stateVersion: number | null;
}

type LoadedReservation =
  | { row: ReservationRow }
  | { result: EmailAddressConfirmationResult };

class StaleEmailConfirmationError extends Error {}

@injectable()
export class EmailAddressReservationRepositoryImpl implements EmailAddressReservationRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async createOrReplace(reservation: EmailAddressReservation): Promise<void> {
    await this.knex.transaction(async trx => {
      await trx('email_address_reservations')
        .where({ status: 'pending' })
        .where('expires_at', '<=', reservation.createdAt)
        .update({ status: 'expired', updated_at: reservation.createdAt });

      await trx('email_address_reservations')
        .where({ user_id: reservation.userId, purpose: reservation.purpose, status: 'pending' })
        .update({ status: 'cancelled', cancelled_at: reservation.createdAt, updated_at: reservation.createdAt });

      await trx('email_address_reservations').insert(this.toRow(reservation));
    });
  }

  async findActiveByEmail(email: string, now = new Date()): Promise<EmailAddressReservation | null> {
    const row = await this.knex<ReservationRow>('email_address_reservations')
      .where({ email, status: 'pending' })
      .where('expires_at', '>', now)
      .first();
    return row ? this.toDomain(row) : null;
  }

  async findActiveByUserPurpose(
    userId: string,
    purpose: EmailAddressReservationPurpose,
    now = new Date(),
  ): Promise<EmailAddressReservation | null> {
    const row = await this.knex<ReservationRow>('email_address_reservations')
      .where({ user_id: userId, purpose, status: 'pending' })
      .where('expires_at', '>', now)
      .first();
    return row ? this.toDomain(row) : null;
  }

  async replaceToken(input: {
    id: string;
    userId: string;
    expectedTokenHash: string;
    tokenHash: string;
    resendCount: number;
    resendAvailableAt: Date;
    expiresAt: Date;
    updatedAt: Date;
  }): Promise<boolean> {
    return await this.knex('email_address_reservations')
      .where({
        id: input.id,
        user_id: input.userId,
        token_hash: input.expectedTokenHash,
        status: 'pending',
      })
      .update({
        token_hash: input.tokenHash,
        resend_count: input.resendCount,
        resend_available_at: input.resendAvailableAt,
        expires_at: input.expiresAt,
        updated_at: input.updatedAt,
      }) === 1;
  }

  async cancel(userId: string, purpose: EmailAddressReservationPurpose, now: Date): Promise<boolean> {
    return await this.knex('email_address_reservations')
      .where({ user_id: userId, purpose, status: 'pending' })
      .update({ status: 'cancelled', cancelled_at: now, updated_at: now }) === 1;
  }

  async cancelIfCurrent(input: {
    id: string;
    userId: string;
    purpose: EmailAddressReservationPurpose;
    expectedTokenHash: string;
    now: Date;
  }): Promise<boolean> {
    return await this.knex('email_address_reservations')
      .where({
        id: input.id,
        user_id: input.userId,
        purpose: input.purpose,
        token_hash: input.expectedTokenHash,
        status: 'pending',
      })
      .update({ status: 'cancelled', cancelled_at: input.now, updated_at: input.now }) === 1;
  }

  async confirm(
    purpose: EmailAddressReservationPurpose,
    tokenHash: string,
    now: Date,
    transaction?: DatabaseTransactionContext,
  ): Promise<EmailAddressConfirmationResult> {
    const confirmInTransaction = async (trx: Knex.Transaction): Promise<EmailAddressConfirmationResult> => {
      const loaded = await this.loadReservationForConfirmation(trx, purpose, tokenHash, now);
      if ('result' in loaded) return loaded.result;

      const { row } = loaded;
      const user = await this.loadCurrentConfirmationUser(trx, row);
      const validationFailure = await this.getConfirmationValidationFailure(trx, purpose, row, user, now);
      if (validationFailure) return validationFailure;

      await this.applyEmailConfirmation(trx, purpose, row, user, now);
      await this.consumeReservation(trx, purpose, row, now);
      await this.enqueueAccountEmailNotifications(trx, purpose, row, user, now);

      return {
        status: 'confirmed',
        purpose,
        userId: row.user_id,
        previousEmail: row.previous_email,
        email: row.email,
        initiatingSessionId: row.initiating_session_id,
        userName: typeof user.name === 'string' ? user.name : undefined,
      };
    };

    try {
      return transaction
        ? await confirmInTransaction(getKnexTransaction(transaction))
        : await this.knex.transaction(confirmInTransaction);
    } catch (error) {
      if (error instanceof StaleEmailConfirmationError) return { status: 'stale_user' };
      throw error;
    }
  }

  private async loadReservationForConfirmation(
    trx: Knex.Transaction,
    purpose: EmailAddressReservationPurpose,
    tokenHash: string,
    now: Date,
  ): Promise<LoadedReservation> {
    const row = await trx<ReservationRow>('email_address_reservations')
      .where({ purpose, token_hash: tokenHash })
      .first()
      .forUpdate();
    if (!row) return { result: { status: 'invalid' } };
    if (row.status === 'confirmed') return { result: { status: 'consumed' } };
    if (row.status === 'cancelled') return { result: { status: 'cancelled' } };
    if (row.status !== 'pending') return { result: { status: 'invalid' } };
    if (new Date(row.expires_at) > now) return { row };

    await trx('email_address_reservations')
      .where({ id: row.id, status: 'pending' })
      .update({ status: 'expired', updated_at: now });
    return { result: { status: 'expired' } };
  }

  private async loadCurrentConfirmationUser(
    trx: Knex.Transaction,
    row: ReservationRow,
  ): Promise<ConfirmationUserRow> {
    const user = await trx<ConfirmationUserRow>('users').where({ id: row.user_id }).first().forUpdate();
    if (!user || Number(user.stateVersion ?? 0) !== Number(row.expected_user_state_version)) {
      throw new StaleEmailConfirmationError();
    }
    return user;
  }

  private async getConfirmationValidationFailure(
    trx: Knex.Transaction,
    purpose: EmailAddressReservationPurpose,
    row: ReservationRow,
    user: ConfirmationUserRow,
    now: Date,
  ): Promise<EmailAddressConfirmationResult | null> {
    if (purpose === 'account_email_change' && this.normalize(user.email) !== this.normalize(row.previous_email)) {
      return { status: 'stale_user' };
    }
    if (await this.hasEmailCollision(trx, row.user_id, row.email, row.id, now)) {
      return { status: 'email_unavailable' };
    }
    if (purpose === 'account_email_change' && !await this.hasVerifiedLinkedEmail(trx, row.user_id, row.email)) {
      return { status: 'email_not_linked' };
    }
    return null;
  }

  private async applyEmailConfirmation(
    trx: Knex.Transaction,
    purpose: EmailAddressReservationPurpose,
    row: ReservationRow,
    user: ConfirmationUserRow,
    now: Date,
  ): Promise<void> {
    const nextStateVersion = Number(user.stateVersion ?? 0) + 1;
    if (purpose === 'registration') {
      await this.activateRegisteredUser(trx, row, user, nextStateVersion, now);
      return;
    }
    if (purpose === 'email_sign_in') {
      await this.verifyEmailSignInIdentity(trx, row, user, nextStateVersion, now);
      return;
    }

    await this.updateCanonicalEmail(trx, row, nextStateVersion, now);
    await this.moveMatchingEmailIdentity(trx, row.user_id, row.previous_email, row.email, now);
  }

  private async activateRegisteredUser(
    trx: Knex.Transaction,
    row: ReservationRow,
    user: ConfirmationUserRow,
    nextStateVersion: number,
    now: Date,
  ): Promise<void> {
    const identityUpdated = await this.verifyTargetEmailIdentity(trx, row.user_id, row.email, now);
    if (!identityUpdated || user.status !== 'pending') throw new StaleEmailConfirmationError();
    const userUpdated = await trx('users').where({ id: row.user_id, stateVersion: row.expected_user_state_version }).update({
      email: row.email,
      status: 'active',
      stateVersion: nextStateVersion,
      updatedAt: now,
    });
    if (userUpdated !== 1) throw new StaleEmailConfirmationError();
  }

  private async verifyEmailSignInIdentity(
    trx: Knex.Transaction,
    row: ReservationRow,
    user: ConfirmationUserRow,
    nextStateVersion: number,
    now: Date,
  ): Promise<void> {
    const identityUpdated = await this.verifyTargetEmailIdentity(trx, row.user_id, row.email, now);
    if (!identityUpdated) throw new StaleEmailConfirmationError();
    const userUpdated = await trx('users').where({ id: row.user_id, stateVersion: row.expected_user_state_version }).update({
      email: user.email || row.email,
      stateVersion: nextStateVersion,
      updatedAt: now,
    });
    if (userUpdated !== 1) throw new StaleEmailConfirmationError();
  }

  private async updateCanonicalEmail(
    trx: Knex.Transaction,
    row: ReservationRow,
    nextStateVersion: number,
    now: Date,
  ): Promise<void> {
    const userUpdated = await trx('users').where({ id: row.user_id, stateVersion: row.expected_user_state_version }).update({
      email: row.email,
      stateVersion: nextStateVersion,
      updatedAt: now,
    });
    if (userUpdated !== 1) throw new StaleEmailConfirmationError();
  }

  private async consumeReservation(
    trx: Knex.Transaction,
    purpose: EmailAddressReservationPurpose,
    row: ReservationRow,
    now: Date,
  ): Promise<void> {
    const reservationUpdated = await trx('email_address_reservations').where({ id: row.id, status: 'pending' }).update({
      status: 'confirmed',
      consumed_at: now,
      updated_at: now,
    });
    if (reservationUpdated !== 1) throw new StaleEmailConfirmationError();
    await trx('email_address_reservations')
      .where({ user_id: row.user_id, purpose, status: 'pending' })
      .whereNot({ id: row.id })
      .update({ status: 'cancelled', cancelled_at: now, updated_at: now });
  }

  private async enqueueAccountEmailNotifications(
    trx: Knex.Transaction,
    purpose: EmailAddressReservationPurpose,
    row: ReservationRow,
    user: ConfirmationUserRow,
    now: Date,
  ): Promise<void> {
    if (purpose !== 'account_email_change') return;
    const recipients = row.previous_email
      ? [{ recipient_kind: 'old_email', email: row.previous_email }, { recipient_kind: 'new_email', email: row.email }]
      : [{ recipient_kind: 'new_email', email: row.email }];
    await trx('account_email_change_notifications').insert(recipients.map(recipient => ({
      id: crypto.randomUUID(),
      reservation_id: row.id,
      user_id: row.user_id,
      recipient_kind: recipient.recipient_kind,
      email: recipient.email,
      user_name: user.name,
      status: 'pending',
      attempt_count: 0,
      next_attempt_at: now,
      created_at: now,
      updated_at: now,
    })));
  }

  async cleanupExpired(now: Date): Promise<number> {
    return await this.knex('email_address_reservations')
      .where({ status: 'pending' })
      .where('expires_at', '<=', now)
      .update({ status: 'expired', updated_at: now });
  }

  private async hasEmailCollision(
    trx: Knex.Transaction,
    userId: string,
    email: string,
    reservationId: string,
    now: Date,
  ): Promise<boolean> {
    const canonical = await trx('users').whereRaw('LOWER(??) = ?', ['email', email]).whereNot({ id: userId }).first();
    if (canonical) return true;

    const identity = await trx('user_identities')
      .whereIn('provider', ['email', 'google', 'msentra', 'apple'])
      .whereNot({ userId })
      .whereNotNull('verifiedAt')
      .whereRaw('LOWER(??) = ?', ['email', email])
      .first();
    if (identity) return true;

    return Boolean(await trx('email_address_reservations')
      .where({ email, status: 'pending' })
      .where('expires_at', '>', now)
      .whereNot({ id: reservationId })
      .first());
  }

  private async hasVerifiedLinkedEmail(trx: Knex.Transaction, userId: string, email: string): Promise<boolean> {
    return Boolean(await trx('user_identities')
      .where({ userId })
      .whereIn('provider', ['email', 'google', 'msentra', 'apple'])
      .whereNotNull('verifiedAt')
      .whereRaw('LOWER(??) = ?', ['email', email])
      .first());
  }

  private async verifyTargetEmailIdentity(
    trx: Knex.Transaction,
    userId: string,
    email: string,
    now: Date,
  ): Promise<boolean> {
    return await trx('user_identities')
      .where({ userId, provider: 'email' })
      .whereRaw('LOWER(??) = ?', ['email', email])
      .update({ verifiedAt: now, updatedAt: now }) === 1;
  }

  private async moveMatchingEmailIdentity(
    trx: Knex.Transaction,
    userId: string,
    previousEmail: string | null,
    email: string,
    now: Date,
  ): Promise<void> {
    if (!previousEmail) return;
    const sourceIdentity = await trx('user_identities')
      .where({ userId, provider: 'email' })
      .whereNotNull('verifiedAt')
      .where(builder => builder
        .whereRaw('LOWER(??) = ?', ['email', previousEmail])
        .orWhereRaw('LOWER(??) = ?', ['providerUserId', previousEmail]))
      .first()
      .forUpdate();
    if (!sourceIdentity) return;

    const redundantTargetIdentity = await trx('user_identities')
      .where({ userId, provider: 'email' })
      .whereNot({ id: sourceIdentity.id })
      .where(builder => builder
        .whereRaw('LOWER(??) = ?', ['email', email])
        .orWhereRaw('LOWER(??) = ?', ['providerUserId', email]))
      .first()
      .forUpdate();
    if (redundantTargetIdentity) {
      await trx('user_identities').where({ id: redundantTargetIdentity.id, userId }).del();
    }

    await trx('user_identities')
      .where({ id: sourceIdentity.id, userId })
      .update({ providerUserId: email, email, updatedAt: now });
  }

  private normalize(value: unknown): string | null {
    return typeof value === 'string' ? value.trim().toLowerCase() : null;
  }

  private toRow(reservation: EmailAddressReservation): ReservationRow {
    return {
      id: reservation.id,
      user_id: reservation.userId,
      purpose: reservation.purpose,
      email: reservation.email,
      previous_email: reservation.previousEmail ?? null,
      expected_user_state_version: reservation.expectedUserStateVersion,
      initiating_session_id: reservation.initiatingSessionId ?? null,
      token_hash: reservation.tokenHash,
      resend_count: reservation.resendCount,
      resend_available_at: reservation.resendAvailableAt,
      created_at: reservation.createdAt,
      updated_at: reservation.updatedAt,
      expires_at: reservation.expiresAt,
      status: reservation.status,
      consumed_at: reservation.consumedAt ?? null,
      cancelled_at: reservation.cancelledAt ?? null,
    };
  }

  private toDomain(row: ReservationRow): EmailAddressReservation {
    return {
      id: row.id,
      userId: row.user_id,
      purpose: row.purpose,
      email: row.email,
      previousEmail: row.previous_email,
      expectedUserStateVersion: Number(row.expected_user_state_version),
      initiatingSessionId: row.initiating_session_id,
      tokenHash: row.token_hash,
      resendCount: Number(row.resend_count),
      resendAvailableAt: new Date(row.resend_available_at),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      expiresAt: new Date(row.expires_at),
      status: row.status,
      consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
      cancelledAt: row.cancelled_at ? new Date(row.cancelled_at) : null,
    };
  }
}
