import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import {
  OwnerBootstrapConcurrencyError,
  OwnerBootstrapError,
} from '../../../domain/errors/OwnerAuthorityErrors.js';
import {
  OWNER_BOOTSTRAP_ID,
  type InitialOwnerBootstrapResult,
  type InitialOwnerCandidate,
  type OwnerBootstrap,
  type OwnerBootstrapInspection,
  type OwnerSignInCapabilities,
  type OwnerPasswordResetCandidate,
  type OwnerPasswordResetTarget,
} from '../../../domain/models/OwnerBootstrap.js';
import type { User } from '../../../domain/models/User.js';
import type { OwnerBootstrapRepository } from '../../../domain/ports/repositories/OwnerBootstrapRepository.js';
import {
  hasActiveSignInCapableOwner,
  lockOwnerBootstrap,
} from '../owner/OwnerAuthorityPersistence.js';
import UserTypes from '../../di/types.js';

@injectable()
export class OwnerBootstrapRepositoryImpl implements OwnerBootstrapRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knex: Knex,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {}

  async inspect(): Promise<OwnerBootstrapInspection> {
    const row = await this.knex('owner_bootstrap').where({ id: OWNER_BOOTSTRAP_ID }).first();
    if (!row) throw new OwnerBootstrapError('Owner bootstrap state is missing. Run the current database migrations.');
    const owner = await this.knex('users').where({ role: 'owner' }).first('id');
    return {
      bootstrap: this.toDomain(row),
      hasOwnerRecord: Boolean(owner),
      hasActiveSignInCapableOwner: await hasActiveSignInCapableOwner(
        this.knex,
        this.signInCapabilities,
      ),
    };
  }

  async bootstrap(candidate?: InitialOwnerCandidate): Promise<InitialOwnerBootstrapResult> {
    return this.withSqliteRetry(() => this.knex.transaction(async trx => {
      const bootstrap = await lockOwnerBootstrap(trx);
      if (bootstrap.completedAt) return this.resolveConcurrentCompletion(trx, bootstrap, candidate);

      const existingOwner = await trx('users')
        .where({ role: 'owner' })
        .orderBy('createdAt', 'asc')
        .orderBy('id', 'asc')
        .first();
      if (existingOwner) {
        await this.ensureOwnerIsAllowed(trx, existingOwner);
        await this.completeBootstrap(trx, existingOwner.id, 'owner_bootstrap_existing_owner_sealed');
        return { status: 'sealed_existing_owner', userId: existingOwner.id };
      }

      if (!candidate) {
        throw new OwnerBootstrapError(
          'Initial owner bootstrap requires INITIAL_OWNER_EMAIL and INITIAL_OWNER_PASSWORD.',
        );
      }
      await this.assertCandidateIsUnique(trx, candidate);
      await trx('users').insert(this.toUserRow(candidate.user));
      await trx('user_identities').insert(this.toIdentityRow(candidate));
      await this.ensureOwnerIsAllowed(trx, candidate.user);
      await this.completeBootstrap(trx, candidate.user.id, 'owner_bootstrap_completed');
      return { status: 'created', userId: candidate.user.id };
    }));
  }

  async recover(candidate: InitialOwnerCandidate): Promise<User> {
    return this.withSqliteRetry(() => this.knex.transaction(async trx => {
      const bootstrap = await lockOwnerBootstrap(trx);
      if (!bootstrap.completedAt) {
        throw new OwnerBootstrapError('Owner recovery is unavailable until initial owner bootstrap is sealed.');
      }
      if (await hasActiveSignInCapableOwner(trx, this.signInCapabilities)) {
        throw new OwnerBootstrapError('Owner recovery refused because an active owner can still sign in.');
      }

      await this.assertCandidateIsUnique(trx, candidate);
      await trx('users').insert(this.toUserRow(candidate.user));
      await trx('user_identities').insert(this.toIdentityRow(candidate));
      await this.ensureOwnerIsAllowed(trx, candidate.user);
      await this.insertSecurityEvent(trx, {
        userId: candidate.user.id,
        eventType: 'owner_break_glass_recovered',
        severity: 'critical',
        outcome: 'success',
        metadata: { flow: 'offline_owner_recovery', privileged: true },
      });
      return candidate.user;
    }));
  }

  async inspectPasswordResetTarget(email: string): Promise<OwnerPasswordResetTarget> {
    const bootstrap = await this.knex('owner_bootstrap').where({ id: OWNER_BOOTSTRAP_ID }).first('completedAt');
    if (!bootstrap?.completedAt) {
      throw new OwnerBootstrapError('Owner password reset is unavailable until initial owner bootstrap is sealed.');
    }
    const matches = await this.findPasswordResetTargets(this.knex, email);
    if (matches.length !== 1) {
      throw new OwnerBootstrapError('The requested owner does not have one verified local password identity.');
    }
    return this.toPasswordResetTarget(matches[0]);
  }

  async resetPassword(candidate: OwnerPasswordResetCandidate): Promise<void> {
    await this.withSqliteRetry(() => this.knex.transaction(async trx => {
      const bootstrap = await lockOwnerBootstrap(trx);
      if (!bootstrap.completedAt) {
        throw new OwnerBootstrapError('Owner password reset is unavailable until initial owner bootstrap is sealed.');
      }

      const matches = await this.findPasswordResetTargets(trx, candidate.email);
      if (matches.length !== 1 || !this.matchesResetCandidate(matches[0], candidate)) {
        throw new OwnerBootstrapConcurrencyError('Owner password authority changed concurrently.');
      }

      const now = new Date();
      const identityUpdated = await trx('user_identities')
        .where({ id: candidate.identityId, userId: candidate.userId, passwordHash: candidate.passwordHash })
        .update({ passwordHash: candidate.newPasswordHash, updatedAt: now });
      const userUpdated = await trx('users')
        .where({
          id: candidate.userId,
          role: 'owner',
          type: 'user',
          status: 'active',
          authSessionVersion: candidate.authSessionVersion,
          stateVersion: candidate.stateVersion,
        })
        .update({
          authSessionVersion: candidate.authSessionVersion + 1,
          stateVersion: candidate.stateVersion + 1,
          updatedAt: now,
        });
      if (identityUpdated !== 1 || userUpdated !== 1) {
        throw new OwnerBootstrapConcurrencyError('Owner password authority changed concurrently.');
      }

      const sessionIds = trx('auth_sessions').select('id').where({ userId: candidate.userId });
      await trx('auth_refresh_tokens')
        .whereIn('sessionId', sessionIds)
        .whereNull('revokedAt')
        .update({ revokedAt: now, updatedAt: now });
      await trx('auth_sessions')
        .where({ userId: candidate.userId })
        .whereNull('revokedAt')
        .update({ revokedAt: now, revocationReason: 'owner_reset', updatedAt: now });
      await trx('auth_tokens')
        .where({ userId: candidate.userId })
        .whereNull('usedAt')
        .whereNull('revokedAt')
        .update({ revokedAt: now });
      await trx('account_access_recovery_requests')
        .where({ userId: candidate.userId })
        .whereNull('completedAt')
        .whereNull('rejectedAt')
        .whereNull('canceledAt')
        .update({
          canceledAt: now,
          canceledByUserId: candidate.userId,
          operationToken: null,
          operationExpiresAt: null,
          lockedAt: null,
          lockedUntil: null,
          lockReason: null,
          stateVersion: trx.raw('COALESCE("stateVersion", 0) + 1'),
          updatedAt: now,
        });
      await this.insertSecurityEvent(trx, {
        userId: candidate.userId,
        eventType: 'owner_password_reset_offline',
        severity: 'critical',
        outcome: 'success',
        metadata: { flow: 'offline_owner_password_reset', privileged: true },
      });
    }));
  }

  private async resolveConcurrentCompletion(
    trx: Knex.Transaction,
    bootstrap: any,
    candidate?: InitialOwnerCandidate,
  ): Promise<InitialOwnerBootstrapResult> {
    const userId = String(bootstrap.initialOwnerUserId ?? '');
    if (!userId) throw new OwnerBootstrapError('Owner bootstrap is completed without an initial owner reference.');
    if (candidate) {
      const winner = await trx('users as users')
        .join('user_identities as identities', function joinWinnerIdentity() {
          this.on('identities.userId', '=', 'users.id')
            .andOnVal('identities.provider', '=', 'email');
        })
        .where('users.id', userId)
        .first('users.email', 'identities.passwordHash');
      const equivalent = winner
        && winner.email?.toLowerCase() === candidate.user.email?.toLowerCase()
        && typeof winner.passwordHash === 'string'
        && await bcrypt.compare(candidate.password, winner.passwordHash);
      if (!equivalent) {
        throw new OwnerBootstrapConcurrencyError('A different initial owner configuration won the concurrent bootstrap.');
      }
    }
    return { status: 'completed_concurrently', userId };
  }

  private async completeBootstrap(
    trx: Knex.Transaction,
    userId: string,
    eventType: string,
  ): Promise<void> {
    const now = new Date();
    const updated = await trx('owner_bootstrap')
      .where({ id: OWNER_BOOTSTRAP_ID })
      .whereNull('completedAt')
      .update({ initialOwnerUserId: userId, completedAt: now, updatedAt: now });
    if (updated !== 1) throw new OwnerBootstrapConcurrencyError('Owner bootstrap authority changed concurrently.');
    await this.insertSecurityEvent(trx, {
      userId,
      eventType,
      severity: 'critical',
      outcome: 'success',
      metadata: { flow: 'initial_owner_bootstrap', privileged: true },
    });
  }

  private async assertCandidateIsUnique(trx: Knex.Transaction, candidate: InitialOwnerCandidate): Promise<void> {
    const email = candidate.user.email;
    const existingUser = email ? await trx('users').whereRaw('LOWER(email) = LOWER(?)', [email]).first('id', 'role') : null;
    const existingIdentity = email
      ? await trx('user_identities')
          .whereRaw('LOWER(email) = LOWER(?) OR (provider = ? AND LOWER("providerUserId") = LOWER(?))', [email, 'email', email])
          .first('id')
      : null;
    if (existingUser || existingIdentity) {
      throw new OwnerBootstrapError('The configured initial owner email already belongs to another account.');
    }
  }

  private findPasswordResetTargets(query: Knex | Knex.Transaction, email: string): Promise<any[]> {
    return query('users as users')
      .join('user_identities as identities', 'identities.userId', 'users.id')
      .where({
        'users.role': 'owner',
        'users.type': 'user',
        'users.status': 'active',
        'identities.provider': 'email',
      })
      .whereNotNull('identities.verifiedAt')
      .whereNotNull('identities.passwordHash')
      .whereRaw('LOWER(COALESCE(identities.email, identities."providerUserId")) = LOWER(?)', [email])
      .select(
        'users.id as userId',
        'users.authSessionVersion',
        'users.stateVersion',
        'identities.id as identityId',
        'identities.passwordHash',
      );
  }

  private toPasswordResetTarget(row: any): OwnerPasswordResetTarget {
    return {
      userId: String(row.userId),
      identityId: String(row.identityId),
      passwordHash: String(row.passwordHash),
      authSessionVersion: Number(row.authSessionVersion ?? 0),
      stateVersion: Number(row.stateVersion ?? 0),
    };
  }

  private matchesResetCandidate(row: any, candidate: OwnerPasswordResetCandidate): boolean {
    const current = this.toPasswordResetTarget(row);
    return current.userId === candidate.userId
      && current.identityId === candidate.identityId
      && current.passwordHash === candidate.passwordHash
      && current.authSessionVersion === candidate.authSessionVersion
      && current.stateVersion === candidate.stateVersion;
  }

  private async ensureOwnerIsAllowed(
    trx: Knex.Transaction,
    owner: Pick<User, 'id' | 'email'>,
  ): Promise<void> {
    const identityRows = await trx('user_identities')
      .where({ userId: owner.id })
      .whereIn('provider', ['email', 'msentra', 'apple'])
      .whereNotNull('verifiedAt')
      .whereNotNull('email')
      .select('email');
    const emails = new Set<string>();
    if (owner.email) emails.add(owner.email.toLowerCase());
    for (const identity of identityRows) {
      if (identity.email) emails.add(String(identity.email).toLowerCase());
    }
    if (emails.size === 0) return;

    await trx('allowed_users')
      .insert([...emails].map(email => ({
        id: randomUUID(),
        email,
        addedBy: owner.id,
        addedAt: new Date(),
      })))
      .onConflict('email')
      .ignore();
  }

  private toUserRow(user: User): Record<string, unknown> {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      status: user.status,
      role: user.role,
      type: user.type,
      servicePurpose: user.servicePurpose ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      stateVersion: user.stateVersion ?? 0,
      authSessionVersion: user.authSessionVersion ?? 0,
    };
  }

  private toIdentityRow(candidate: InitialOwnerCandidate): Record<string, unknown> {
    return {
      id: candidate.identity.id,
      userId: candidate.identity.userId,
      provider: candidate.identity.provider,
      providerNamespace: candidate.identity.providerNamespace,
      providerUserId: candidate.identity.providerUserId,
      email: candidate.identity.email,
      passwordHash: candidate.identity.passwordHash,
      verifiedAt: candidate.identity.verifiedAt,
      createdAt: candidate.identity.createdAt,
      updatedAt: candidate.identity.updatedAt,
    };
  }

  private async insertSecurityEvent(
    trx: Knex.Transaction,
    event: {
      userId: string;
      eventType: string;
      severity: string;
      outcome: string;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    await trx('security_events').insert({
      id: randomUUID(),
      ...event,
      metadata: JSON.stringify(event.metadata),
      createdAt: new Date(),
    });
  }

  private toDomain(row: any): OwnerBootstrap {
    return {
      id: OWNER_BOOTSTRAP_ID,
      initialOwnerUserId: row.initialOwnerUserId ?? null,
      completedAt: row.completedAt ? new Date(row.completedAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private async withSqliteRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!this.isSqliteBusy(error) || attempt === 4) throw error;
        await new Promise(resolve => setTimeout(resolve, attempt * 15));
      }
    }
    throw new OwnerBootstrapError('Owner bootstrap retry budget was exhausted.');
  }

  private isSqliteBusy(error: unknown): boolean {
    const candidate = error as { code?: string; message?: string };
    return candidate.code === 'SQLITE_BUSY' || /database is locked/i.test(candidate.message ?? '');
  }
}
