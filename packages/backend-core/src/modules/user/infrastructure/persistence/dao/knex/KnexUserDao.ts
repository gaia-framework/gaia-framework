import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { User } from '../../../../domain/models/User.js';
import { UserIdentity } from '../../../../domain/models/UserIdentity.js';
import { UserDao } from '../UserDao.js';
import {
  DuplicateAccountSummary,
  EmailSignInMethodRegistrationResult,
  FirstPartyUserRegistrationResult,
} from '../../../../domain/ports/repositories/UserRepository.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import { randomUUID } from "node:crypto";
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import {
  assertActiveSignInCapableOwner,
  lockOwnerBootstrap,
} from '../../owner/OwnerAuthorityPersistence.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';
import UserTypes from '../../../di/types.js';

@injectable()
export class KnexUserDao implements UserDao {
  private readonly knexClient: Knex;
  private readonly userOwnedTables = [
    'api_keys',
    'auth_tokens',
    'realtime_sessions',
    'conversations',
    'embeddings',
    'instructions',
    'media',
    'memories',
    'oauth_temp_states',
    'oauth_tokens',
    'prompts',
    'auth_sessions',
    'runs',
    'task_definitions',
    'task_executions',
    'voices',
    'workspace_runs',
  ];

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {
    this.knexClient = knexClient;
  }

  async findByEmail(email: string): Promise<User | null> {
    const row = await this.knexClient('users').where({ email }).first();

    return row ? this.toDomain(row) : null;
  }

  async findByUserId(userId: string): Promise<User | null> {
    const row = await this.knexClient('users').where({ id: userId }).first();

    return row ? this.toDomain(row) : null;
  }

  async findByRole(role: string): Promise<User[] | null> {
    const rows = await this.knexClient('users').where({ role });

    return rows.length > 0 ? rows.map(this.toDomain) : null;
  }

  async resolveExternalUser(
    provider: string,
    providerUserId: string,
    providerUsername?: string,
  ): Promise<User> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.resolveExternalUserTransaction(
          provider,
          providerUserId,
          providerUsername,
        );
      } catch (error) {
        if (this.isExternalIdentityUniqueViolation(error)) {
          const winner = await this.findExternalUser(provider, providerUserId);

          if (!winner)
            throw error;

          return winner;
        }

        if (!this.isSqliteBusy(error) || attempt === 3)
          throw error;

        await new Promise(resolve => setTimeout(resolve, attempt * 10));
      }
    }

    throw new Error("External user resolution retry budget was exhausted");
  }

  async registerFirstPartyUser(
    user: User,
    identity: UserIdentity,
  ): Promise<FirstPartyUserRegistrationResult> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.registerFirstPartyUserTransaction(user, identity);
      } catch (error) {
        if (this.isUniqueConstraintViolation(error)) {
          const recovered = await this.recoverFirstPartyRegistrationConflict(user, identity);

          if (recovered)
            return recovered;
        }

        if (!this.isSqliteBusy(error) || attempt === 3)
          throw error;

        await new Promise(resolve => setTimeout(resolve, attempt * 10));
      }
    }

    throw new Error("First-party user registration retry budget was exhausted");
  }

  async addEmailSignInMethod(
    user: User,
    identity: UserIdentity,
  ): Promise<EmailSignInMethodRegistrationResult> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await this.addEmailSignInMethodTransaction(user, identity);
      } catch (error) {
        if (this.isUniqueConstraintViolation(error)) {
          return { status: "email_conflict" };
        }

        if (!this.isSqliteBusy(error) || attempt === 3)
          throw error;

        await new Promise(resolve => setTimeout(resolve, attempt * 10));
      }
    }

    throw new Error("Email sign-in registration retry budget was exhausted");
  }

  async save(user: User): Promise<void> {
    try {
      await this.knexClient.transaction(async trx => {
        let existing = await trx('users').where({ id: user.id }).first('role', 'status', 'type');

        if (user.role === 'owner' || existing?.role === 'owner') {
          await lockOwnerBootstrap(trx);

          existing = await trx('users').where({ id: user.id }).first('role', 'status', 'type');
        }

        const ownerAuthorityCanBeReduced = existing?.role === 'owner'
          && (user.role !== 'owner' || user.status !== 'active' || user.type !== 'user');

        const expectedVersion = user.stateVersion ?? 0;
        const updated = await trx('users')
          .where({ id: user.id, stateVersion: expectedVersion })
          .update({
            ...this.toPersistence(user),
            stateVersion: expectedVersion + 1,
          });

        if (updated === 1) {
          if (ownerAuthorityCanBeReduced) {
            await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
          }

          user.stateVersion = expectedVersion + 1;

          return;
        }

        const exists = await trx('users').where({ id: user.id }).first('id');

        if (exists)
          throw new Error('User changed concurrently');

        await trx('users').insert({
          ...this.toPersistence(user),
          stateVersion: expectedVersion,
        });

        user.stateVersion = expectedVersion;
      });
    } catch (error) {
      if (error instanceof AppError)
        throw error;

      if (error instanceof Error && error.message === 'User changed concurrently') {
        throw error;
      }
      if (this.isUniqueConstraintViolation(error)) {
        throw new Error(
          user.role === 'owner' ? 'Owner user already exists' : 'User already exists',
          { cause: error },
        );
      }

      throw new Error(`Error saving user: ${error}`, { cause: error });
    }
  }

  async getUserCount(): Promise<number> {
    const result = await this.knexClient('users').count('id as count') as Array<{ count: string }>;

    return parseInt(result[0].count, 10);
  }

  async getUsers(): Promise<User[]> {
    const rows = await this.knexClient('users');

    return rows.map(this.toDomain);
  }

  async getActiveBotServiceUserIds(): Promise<string[]> {
    const rows = await this.knexClient('users')
      .where({
        status: 'active',
        type: 'service',
        servicePurpose: 'bot',
      })
      .orderBy('id', 'asc')
      .select<{ id: string }[]>('id');

    return rows.map(row => row.id);
  }

  async purgeAndDeleteUser(userId: string): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);

      const user = await trx('users').where({ id: userId }).first('role');

      if (!user)
        throw new Error(`User with ID ${userId} not found`);

      await this.purgeUserOwnedDataInTransaction(trx, userId);
      await trx('users').where({ id: userId }).del();

      if (user.role === 'owner') {
        await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
      }
    });
  }

  async getDuplicateAccountSummary(userId: string): Promise<DuplicateAccountSummary> {
    const [conversations, integrations, apiKeys, workspaceRuns] = await Promise.all([
      this.countRowsIfTableExists('conversations', { userId }),
      this.countRowsIfTableExists('oauth_tokens', { userId }),
      this.countRowsIfTableExists('api_keys', { userId }),
      this.countRowsIfTableExists('workspace_runs', { userId }),
    ]);

    return {
      conversations,
      integrations,
      apiKeys,
      workspaces: workspaceRuns,
    };
  }

  async findUsersPendingDeletionBefore(date: Date, limit: number): Promise<User[]> {
    const rows = await this.knexClient('users')
      .where({ status: 'pending_deletion' })
      .andWhere('deletionScheduledForAt', '<=', date)
      .andWhere(query => query.whereNull('deletionRetryAfter').orWhere('deletionRetryAfter', '<=', date))
      .orderByRaw('CASE WHEN ?? IS NULL THEN 0 ELSE 1 END ASC', ['deletionRetryAfter'])
      .orderBy('deletionRetryAfter', 'asc')
      .orderBy('deletionScheduledForAt', 'asc')
      .orderBy('id', 'asc')
      .limit(limit);

    return rows.map(this.toDomain);
  }

  async deferUserDeletion(userId: string, retryAt: Date): Promise<void> {
    await this.knexClient('users').where({ id: userId, status: 'pending_deletion' })
      .update({ deletionRetryAfter: retryAt });
  }

  async deleteUser(userId: string): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);

      const user = await trx('users').where({ id: userId }).first('role');

      if (!user)
        throw new Error(`User with ID ${userId} not found`);

      await trx('users').where({ id: userId }).del();

      if (user.role === 'owner') {
        await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
      }
    });
  }

  private async purgeUserOwnedDataInTransaction(trx: Knex.Transaction, userId: string): Promise<void> {
    const hasMessagesTable = await trx.schema.hasTable('messages');
    const hasConversationsTable = await trx.schema.hasTable('conversations');

    if (hasMessagesTable && hasConversationsTable) {
      const conversationIds = await trx('conversations').where({ userId }).pluck('id');

      if (conversationIds.length > 0)
        await trx('messages').whereIn('conversationId', conversationIds).del();
    }

    if (await trx.schema.hasTable('assistants')) {
      await trx('assistants').where({ createdBy: userId }).del();
    }

    for (const tableName of this.userOwnedTables) {
      if (await trx.schema.hasTable(tableName))
        await trx(tableName).where({ userId }).del();
    }
  }

  private toDomain(row: any): User {
    return {
      id: row.id,
      email: row.email,
      status: row.status,
      name: row.name,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      role: row.role,
      createdBy: row.createdBy,
      type: row.type,
      servicePurpose: row.servicePurpose ?? null,
      deletionRequestedAt: row.deletionRequestedAt ? new Date(row.deletionRequestedAt) : null,
      deletionScheduledForAt: row.deletionScheduledForAt ? new Date(row.deletionScheduledForAt) : null,
      purgedAt: row.purgedAt ? new Date(row.purgedAt) : null,
      stateVersion: Number(row.stateVersion ?? 0),
      authSessionVersion: Number(row.authSessionVersion ?? 0),
    };
  }

  private toPersistence(user: User): Partial<User> {
    return {
      id: user.id,
      email: user.email,
      status: user.status,
      name: user.name,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      role: user.role,
      createdBy: user.createdBy,
      type: user.type,
      servicePurpose: user.servicePurpose ?? null,
      deletionRequestedAt: user.deletionRequestedAt ?? null,
      deletionScheduledForAt: user.deletionScheduledForAt ?? null,
      purgedAt: user.purgedAt ?? null,
      stateVersion: user.stateVersion ?? 0,
      authSessionVersion: user.authSessionVersion ?? 0,
    };
  }

  private async findExternalUser(
    provider: string,
    providerUserId: string,
    query: Knex | Knex.Transaction = this.knexClient,
  ): Promise<User | null> {
    const row = await query("user_identities")
      .join("users", "users.id", "user_identities.userId")
      .where({
        "user_identities.provider": provider,
        "user_identities.providerUserId": providerUserId,
      })
      .select("users.*")
      .first();

    return row ? this.toDomain(row) : null;
  }

  private resolveExternalUserTransaction(
    provider: string,
    providerUserId: string,
    providerUsername?: string,
  ): Promise<User> {
    return this.knexClient.transaction(async trx => {
      const existing = await this.findExternalUser(
        provider,
        providerUserId,
        trx,
      );

      if (existing)
        return existing;

      const now = new Date();
      const user: User = {
        id: randomUUID(),
        email: undefined,
        name: providerUsername,
        status: "active",
        createdAt: now,
        updatedAt: now,
        role: "user",
        type: "user",
        stateVersion: 0,
      };

      await trx("users").insert(this.toPersistence(user));
      await trx("user_identities").insert({
        id: randomUUID(),
        userId: user.id,
        provider,
        providerNamespace: "global",
        providerUserId,
        providerUsername,
        providerDisplayName: providerUsername,
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      });

      return user;
    });
  }

  private registerFirstPartyUserTransaction(
    user: User,
    identity: UserIdentity,
  ): Promise<FirstPartyUserRegistrationResult> {
    return this.knexClient.transaction(async trx => {
      const existingIdentity = await this.findExternalUser(
        identity.provider,
        identity.providerUserId,
        trx,
      );

      if (existingIdentity) {
        return { status: "existing_identity", user: existingIdentity };
      }

      if (await this.hasFirstPartyEmailConflict(user, identity, trx)) {
        const concurrentIdentity = await this.findExternalUser(
          identity.provider,
          identity.providerUserId,
          trx,
        );

        return concurrentIdentity
          ? { status: "existing_identity", user: concurrentIdentity }
          : { status: "email_conflict" };
      }

      await trx("users").insert(this.toPersistence(user));
      await trx("user_identities").insert({
        id: identity.id,
        userId: user.id,
        provider: identity.provider,
        providerNamespace: identity.providerNamespace,
        providerUserId: identity.providerUserId,
        providerUsername: identity.providerUsername,
        providerDisplayName: identity.providerDisplayName,
        email: identity.email,
        passwordHash: identity.passwordHash,
        verifiedAt: identity.verifiedAt,
        createdAt: identity.createdAt,
        updatedAt: identity.updatedAt,
      });

      user.stateVersion = 0;

      return { status: "created", user };
    });
  }

  private addEmailSignInMethodTransaction(
    user: User,
    identity: UserIdentity,
  ): Promise<EmailSignInMethodRegistrationResult> {
    return this.knexClient.transaction(async trx => {
      const persistedUser = await trx("users").where({ id: user.id }).first();

      if (!persistedUser)
        return { status: "user_not_found" };

      const expectedVersion = user.stateVersion ?? 0;

      if (Number(persistedUser.stateVersion ?? 0) !== expectedVersion) {
        return { status: "user_changed" };
      }

      const emailOwner = await trx("users")
        .where({ email: identity.email })
        .whereNot({ id: user.id })
        .first("id");
      const identityOwner = await trx("user_identities")
        .where({ provider: "email" })
        .andWhere(query => query
          .where({ providerUserId: identity.providerUserId })
          .orWhere({ email: identity.email }))
        .whereNot({ userId: user.id })
        .first("id");

      if (emailOwner || identityOwner)
        return { status: "email_conflict" };

      const existingIdentity = await trx("user_identities")
        .where({ userId: user.id, provider: "email" })
        .first();

      if (existingIdentity?.passwordHash)
        return { status: "already_enabled" };

      const updated = await trx("users")
        .where({ id: user.id, stateVersion: expectedVersion })
        .update({
          email: identity.email,
          updatedAt: user.updatedAt,
          stateVersion: expectedVersion + 1,
        });

      if (updated !== 1)
        return { status: "user_changed" };

      if (existingIdentity) {
        await trx("user_identities").where({ id: existingIdentity.id }).update({
          providerUserId: identity.providerUserId,
          email: identity.email,
          passwordHash: identity.passwordHash,
          updatedAt: identity.updatedAt,
        });

        identity.id = existingIdentity.id;
        identity.createdAt = new Date(existingIdentity.createdAt);
      } else {
        await trx("user_identities").insert({
          id: identity.id,
          userId: identity.userId,
          provider: identity.provider,
          providerNamespace: identity.providerNamespace,
          providerUserId: identity.providerUserId,
          providerUsername: identity.providerUsername,
          providerDisplayName: identity.providerDisplayName,
          email: identity.email,
          passwordHash: identity.passwordHash,
          verifiedAt: identity.verifiedAt,
          createdAt: identity.createdAt,
          updatedAt: identity.updatedAt,
        });
      }

      user.stateVersion = expectedVersion + 1;

      return { status: "created", identity };
    });
  }

  private async hasFirstPartyEmailConflict(
    user: User,
    identity: UserIdentity,
    query: Knex | Knex.Transaction = this.knexClient,
  ): Promise<boolean> {
    const userWithEmail = user.email
      ? await query("users").where({ email: user.email }).first("id")
      : undefined;

    if (userWithEmail)
      return true;

    const identityWithEmail = identity.email
      ? await query("user_identities")
        .where({ provider: identity.provider, email: identity.email })
        .first("id")
      : undefined;

    return Boolean(identityWithEmail);
  }

  private async recoverFirstPartyRegistrationConflict(
    user: User,
    identity: UserIdentity,
  ): Promise<FirstPartyUserRegistrationResult | null> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const winner = await this.findExternalUser(
        identity.provider,
        identity.providerUserId,
      );

      if (winner)
        return { status: "existing_identity", user: winner };

      if (!(await this.hasFirstPartyEmailConflict(user, identity)))
        return null;
      if (attempt < 3)
        await new Promise(resolve => setTimeout(resolve, attempt * 10));
    }

    return { status: "email_conflict" };
  }

  private isExternalIdentityUniqueViolation(error: unknown): boolean {
    const candidate = error as {
      code?: string;
      errno?: number;
      message?: string;
    };

    if (
      candidate.code === "23505"
      || candidate.code === "SQLITE_CONSTRAINT_UNIQUE"
      || candidate.errno === 2_067
    ) {
      return true;
    }

    return candidate.code === "SQLITE_CONSTRAINT"
      && /unique constraint failed:\s*user_identities\./i.test(
        candidate.message ?? "",
      );
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    const candidate = error as {
      code?: string;
      errno?: number;
      message?: string;
    };

    return candidate.code === "23505"
      || candidate.code === "SQLITE_CONSTRAINT_UNIQUE"
      || candidate.errno === 2_067
      || /unique constraint|unique failed/i.test(candidate.message ?? "");
  }

  private isSqliteBusy(error: unknown): boolean {
    const candidate = error as {
      code?: string;
      errno?: number;
    };

    return candidate.code === "SQLITE_BUSY" || candidate.errno === 5;
  }

  private async countRowsIfTableExists(tableName: string, whereClause: Record<string, string>): Promise<number> {
    const hasTable = await this.knexClient.schema.hasTable(tableName);

    if (!hasTable) {
      return 0;
    }

    const result = await this.knexClient(tableName)
      .where(whereClause)
      .count<{ count: string }[]>('id as count');

    return parseInt(result[0]?.count ?? '0', 10);
  }
}
