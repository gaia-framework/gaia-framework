import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { AccountAccessRecoveryCompletion, AccountAccessRecoveryEffect, AccountAccessRecoveryEffectInput, AccountAccessRecoveryRequest } from '../../../../domain/models/AccountAccessRecoveryRequest.js';
import { AccountAccessRecoveryRequestDao } from '../AccountAccessRecoveryRequestDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';
import UserTypes from '../../../di/types.js';
import {
  assertActiveSignInCapableOwner,
  isOwner,
  lockOwnerBootstrap,
} from '../../owner/OwnerAuthorityPersistence.js';

@injectable()
export class KnexAccountAccessRecoveryRequestDao implements AccountAccessRecoveryRequestDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {
    this.knexClient = knexClient;
  }

  async create(request: Omit<AccountAccessRecoveryRequest, 'createdAt' | 'updatedAt'>, effects: AccountAccessRecoveryEffectInput[] = []): Promise<AccountAccessRecoveryRequest> {
    const now = new Date();
    const persisted: AccountAccessRecoveryRequest = {
      ...request,
      createdAt: now,
      updatedAt: now,
    };

    await this.knexClient.transaction(async trx => {
      await trx('account_access_recovery_requests').insert(this.toPersistence(persisted));
      await this.insertEffects(trx, effects, now);
    });
    return persisted;
  }

  async saveIfVersion(request: AccountAccessRecoveryRequest, expectedVersion: number, effects: AccountAccessRecoveryEffectInput[] = []): Promise<AccountAccessRecoveryRequest | null> {
    return this.knexClient.transaction(async trx => {
      const now = new Date();
      const rows = await trx('account_access_recovery_requests')
        .where({ id: request.id, stateVersion: expectedVersion })
        .update({
          ...this.toPersistence(request),
          stateVersion: expectedVersion + 1,
          updatedAt: now,
        })
        .returning('*');
      if (!rows[0]) return null;
      await this.insertEffects(trx, effects, now);
      return this.toDomain(rows[0]);
    });
  }

  async claimOperation(
    id: string,
    expectedVersion: number,
    operationToken: string,
    operationExpiresAt: Date,
    now: Date,
  ): Promise<AccountAccessRecoveryRequest | null> {
    const rows = await this.knexClient('account_access_recovery_requests')
      .where({ id, stateVersion: expectedVersion })
      .whereNull('completedAt')
      .whereNull('canceledAt')
      .whereNull('rejectedAt')
      .andWhere('expiresAt', '>', now)
      .andWhere(builder => builder.whereNull('operationToken').orWhere('operationExpiresAt', '<=', now))
      .update({
        operationToken,
        operationExpiresAt,
        stateVersion: expectedVersion + 1,
        updatedAt: now,
      })
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async completeRecovery(input: AccountAccessRecoveryCompletion): Promise<AccountAccessRecoveryRequest | null> {
    return this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);
      const owner = await isOwner(trx, input.userId);
      const now = input.completedAt;
      const claimedRows = await trx('account_access_recovery_requests')
        .where({
          id: input.requestId,
          userId: input.userId,
          stateVersion: input.expectedVersion,
          operationToken: input.operationToken,
        })
        .andWhere('operationExpiresAt', '>', now)
        .whereNull('completedAt')
        .whereNull('canceledAt')
        .whereNull('rejectedAt')
        .update({
          completedAt: now,
          completedByIp: input.completedByIp,
          completedUserAgent: input.completedUserAgent,
          operationToken: null,
          operationExpiresAt: null,
          stateVersion: input.expectedVersion + 1,
          updatedAt: now,
        })
        .returning('*');
      if (!claimedRows[0]) return null;

      const emailIdentity = await trx('user_identities')
        .where({ userId: input.userId, provider: 'email' })
        .first('id');
      if (emailIdentity) {
        await trx('user_identities').where({ id: emailIdentity.id }).update({
          providerUserId: input.normalizedEmail,
          email: input.normalizedEmail,
          passwordHash: input.passwordHash,
          verifiedAt: trx.raw('COALESCE("verifiedAt", ?)', [now]),
          updatedAt: now,
        });
      } else {
        await trx('user_identities').insert({
          id: randomUUID(),
          userId: input.userId,
          provider: 'email',
          providerNamespace: 'global',
          providerUserId: input.normalizedEmail,
          email: input.normalizedEmail,
          passwordHash: input.passwordHash,
          verifiedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }

      const updatedUsers = await trx('users').where({ id: input.userId, status: 'active' }).update({
        email: trx.raw('COALESCE("email", ?)', [input.normalizedEmail]),
        stateVersion: trx.raw('COALESCE("stateVersion", 0) + 1'),
        authSessionVersion: trx.raw('COALESCE("authSessionVersion", 0) + 1'),
        updatedAt: now,
      });
      if (updatedUsers !== 1) {
        throw new Error('Account recovery target is no longer active');
      }
      await trx('user_authenticators').where({ userId: input.userId }).whereNull('revokedAt').update({ revokedAt: now, updatedAt: now });
      await trx('totp_recovery_codes').where({ userId: input.userId }).whereNull('usedAt').whereNull('revokedAt').update({ revokedAt: now });
      await trx('auth_tokens').where({ userId: input.userId }).whereNull('usedAt').whereNull('revokedAt').update({ revokedAt: now });
      const sessionIds = trx('auth_sessions').select('id').where({ userId: input.userId });
      await trx('auth_refresh_tokens').whereIn('sessionId', sessionIds).whereNull('revokedAt').update({ revokedAt: now, updatedAt: now });
      await trx('auth_sessions').where({ userId: input.userId }).whereNull('revokedAt')
        .update({ revokedAt: now, revocationReason: 'account_recovery', updatedAt: now });
      await this.insertEffects(trx, input.effects ?? [], now);
      if (owner) await assertActiveSignInCapableOwner(trx, this.signInCapabilities);

      return this.toDomain(claimedRows[0]);
    });
  }

  async findById(id: string): Promise<AccountAccessRecoveryRequest | null> {
    const row = await this.knexClient('account_access_recovery_requests').where({ id }).first();
    return row ? this.toDomain(row) : null;
  }

  async findActiveByUserId(userId: string, now: Date): Promise<AccountAccessRecoveryRequest[]> {
    const rows = await this.knexClient('account_access_recovery_requests')
      .where({ userId })
      .whereNull('completedAt')
      .whereNull('canceledAt')
      .whereNull('rejectedAt')
      .andWhere('expiresAt', '>', now)
      .orderBy('createdAt', 'desc');

    return rows.map((row: any) => this.toDomain(row));
  }

  async listPendingPrivilegedApproval(now: Date, limit: number): Promise<AccountAccessRecoveryRequest[]> {
    const rows = await this.knexClient('account_access_recovery_requests')
      .where({ requiresAdminApproval: true })
      .whereNotNull('emailVerifiedAt')
      .whereNull('approvedAt')
      .whereNull('completedAt')
      .whereNull('canceledAt')
      .whereNull('rejectedAt')
      .andWhere('availableAt', '<=', now)
      .andWhere('expiresAt', '>', now)
      .orderBy('createdAt', 'asc')
      .limit(limit);

    return rows.map((row: any) => this.toDomain(row));
  }

  async claimNextEffect(now: Date, leaseToken: string, leaseExpiresAt: Date): Promise<AccountAccessRecoveryEffect | null> {
    return this.knexClient.transaction(async trx => {
      await trx('account_access_recovery_effects')
        .where({ status: 'claimed' })
        .andWhere('leaseExpiresAt', '<=', now)
        .update({
          status: 'pending',
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: now,
          errorCode: 'claim_recovered',
          updatedAt: now,
        });
      await trx('account_access_recovery_effects')
        .where({ status: 'processing' })
        .andWhere('leaseExpiresAt', '<=', now)
        .update({
          status: 'outcome_unknown',
          leaseToken: null,
          leaseExpiresAt: null,
          errorCode: 'lease_expired_after_delivery_started',
          updatedAt: now,
        });

      let candidateQuery = trx('account_access_recovery_effects')
        .where({ status: 'pending' })
        .andWhere('nextAttemptAt', '<=', now)
        .orderBy('createdAt', 'asc');
      if (trx.client.config.client === 'pg') {
        candidateQuery = candidateQuery.forUpdate().skipLocked();
      }
      const candidate = await candidateQuery.first('id');
      if (!candidate) return null;

      const rows = await trx('account_access_recovery_effects')
        .where({ id: candidate.id, status: 'pending' })
        .andWhere('nextAttemptAt', '<=', now)
        .update({
          status: 'claimed',
          leaseToken,
          leaseExpiresAt,
          attempts: trx.raw('?? + 1', ['attempts']),
          updatedAt: now,
        })
        .returning('*');
      return rows[0] ? this.toEffect(rows[0]) : null;
    });
  }

  async beginEffectDelivery(id: string, leaseToken: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient('account_access_recovery_effects')
      .where({ id, status: 'claimed', leaseToken })
      .andWhere('leaseExpiresAt', '>', now)
      .update({ status: 'processing', updatedAt: now });
    return updated === 1;
  }

  async completeEffect(id: string, leaseToken: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient('account_access_recovery_effects')
      .where({ id, leaseToken })
      .whereIn('status', ['claimed', 'processing'])
      .update({ status: 'completed', leaseToken: null, leaseExpiresAt: null, errorCode: null, updatedAt: now });
    return updated === 1;
  }

  async retryEffect(id: string, leaseToken: string, nextAttemptAt: Date, errorCode: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient('account_access_recovery_effects')
      .where({ id, status: 'claimed', leaseToken })
      .update({ status: 'pending', leaseToken: null, leaseExpiresAt: null, nextAttemptAt, errorCode, updatedAt: now });
    return updated === 1;
  }

  async failEffect(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient('account_access_recovery_effects')
      .where({ id, status: 'claimed', leaseToken })
      .update({ status: 'failed', leaseToken: null, leaseExpiresAt: null, errorCode, updatedAt: now });
    return updated === 1;
  }

  async markEffectOutcomeUnknown(id: string, leaseToken: string, errorCode: string, now: Date): Promise<boolean> {
    const updated = await this.knexClient('account_access_recovery_effects')
      .where({ id, status: 'processing', leaseToken })
      .update({ status: 'outcome_unknown', leaseToken: null, leaseExpiresAt: null, errorCode, updatedAt: now });
    return updated === 1;
  }

  private async insertEffects(trx: Knex.Transaction, effects: AccountAccessRecoveryEffectInput[], now: Date): Promise<void> {
    if (effects.length === 0) return;
    await trx('account_access_recovery_effects')
      .insert(effects.map(effect => ({
        ...effect,
        context: JSON.stringify(effect.context),
        status: 'pending',
        leaseToken: null,
        leaseExpiresAt: null,
        attempts: 0,
        nextAttemptAt: now,
        errorCode: null,
        createdAt: now,
        updatedAt: now,
      })))
      .onConflict('id')
      .ignore();
  }

  private toEffect(row: any): AccountAccessRecoveryEffect {
    return {
      id: row.id,
      requestId: row.requestId,
      kind: row.kind,
      context: typeof row.context === 'string' ? JSON.parse(row.context) : row.context,
      status: row.status,
      leaseToken: row.leaseToken ?? null,
      leaseExpiresAt: row.leaseExpiresAt ? new Date(row.leaseExpiresAt) : null,
      attempts: Number(row.attempts ?? 0),
      nextAttemptAt: new Date(row.nextAttemptAt),
      errorCode: row.errorCode ?? null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toDomain(row: any): AccountAccessRecoveryRequest {
    return {
      id: row.id,
      userId: row.userId,
      email: row.email,
      recoveryType: row.recoveryType,
      requiresAdminApproval: Boolean(row.requiresAdminApproval),
      requestedIp: row.requestedIp ?? null,
      requestedUserAgent: row.requestedUserAgent ?? null,
      availableAt: new Date(row.availableAt),
      expiresAt: new Date(row.expiresAt),
      emailVerifiedAt: row.emailVerifiedAt ? new Date(row.emailVerifiedAt) : null,
      approvedAt: row.approvedAt ? new Date(row.approvedAt) : null,
      approvedByUserId: row.approvedByUserId ?? null,
      rejectedAt: row.rejectedAt ? new Date(row.rejectedAt) : null,
      rejectedByUserId: row.rejectedByUserId ?? null,
      rejectionReason: row.rejectionReason ?? null,
      canceledAt: row.canceledAt ? new Date(row.canceledAt) : null,
      canceledByUserId: row.canceledByUserId ?? null,
      lockedAt: row.lockedAt ? new Date(row.lockedAt) : null,
      lockedUntil: row.lockedUntil ? new Date(row.lockedUntil) : null,
      lockReason: row.lockReason ?? null,
      completedAt: row.completedAt ? new Date(row.completedAt) : null,
      completedByIp: row.completedByIp ?? null,
      completedUserAgent: row.completedUserAgent ?? null,
      stateVersion: Number(row.stateVersion ?? 0),
      operationToken: row.operationToken ?? null,
      operationExpiresAt: row.operationExpiresAt ? new Date(row.operationExpiresAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toPersistence(request: AccountAccessRecoveryRequest) {
    return {
      id: request.id,
      userId: request.userId,
      email: request.email,
      recoveryType: request.recoveryType,
      requiresAdminApproval: request.requiresAdminApproval,
      requestedIp: request.requestedIp ?? null,
      requestedUserAgent: request.requestedUserAgent ?? null,
      availableAt: request.availableAt,
      expiresAt: request.expiresAt,
      emailVerifiedAt: request.emailVerifiedAt ?? null,
      approvedAt: request.approvedAt ?? null,
      approvedByUserId: request.approvedByUserId ?? null,
      rejectedAt: request.rejectedAt ?? null,
      rejectedByUserId: request.rejectedByUserId ?? null,
      rejectionReason: request.rejectionReason ?? null,
      canceledAt: request.canceledAt ?? null,
      canceledByUserId: request.canceledByUserId ?? null,
      lockedAt: request.lockedAt ?? null,
      lockedUntil: request.lockedUntil ?? null,
      lockReason: request.lockReason ?? null,
      completedAt: request.completedAt ?? null,
      completedByIp: request.completedByIp ?? null,
      completedUserAgent: request.completedUserAgent ?? null,
      stateVersion: request.stateVersion,
      operationToken: request.operationToken ?? null,
      operationExpiresAt: request.operationExpiresAt ?? null,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  }
}
