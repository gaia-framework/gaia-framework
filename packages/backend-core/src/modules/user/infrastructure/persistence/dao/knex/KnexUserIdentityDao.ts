import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { v4 as uuidv4 } from "uuid";
import {
  GLOBAL_IDENTITY_NAMESPACE,
  assertProviderIdentityNamespace,
  type ProviderIdentityLocator,
  type UserIdentity,
} from "../../../../domain/models/UserIdentity.js";
import { UserIdentityDao } from "../UserIdentityDao.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import {
  assertActiveSignInCapableOwner,
  isOwner,
  lockOwnerBootstrap,
} from '../../owner/OwnerAuthorityPersistence.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';
import UserTypes from '../../../di/types.js';
import type { DatabaseTransactionContext } from '../../../../../../shared/persistence/DatabaseUnitOfWork.js';
import { getKnexTransaction } from '../../../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';
import { IdentityLinkConflictError } from '../../../../domain/errors/IdentityLinkConflictError.js';

@injectable()
export class KnexUserIdentityDao implements UserIdentityDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {
    this.knexClient = knexClient;
  }

  async getUserProviderSummaries(): Promise<Pick<UserIdentity, 'userId' | 'provider'>[]> {
    return this.knexClient('user_identities').distinct('userId', 'provider');
  }

  async findById(identityId: string): Promise<UserIdentity | null> {
    const row = await this.knexClient("user_identities").where({ id: identityId }).first();
    return row ? this.toDomain(row) : null;
  }

  async findByProviderUserId(provider: string, providerUserId: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    if (provider === 'msentra') {
      throw new Error('Microsoft identity lookups require a tenant-qualified locator.');
    }
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    const row = await query("user_identities")
      .where({ provider, providerUserId, providerNamespace: GLOBAL_IDENTITY_NAMESPACE })
      .first();
    return row ? this.toDomain(row) : null;
  }

  async findByLocator(locator: ProviderIdentityLocator, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    const row = await query('user_identities').where(locator).first();
    return row ? this.toDomain(row) : null;
  }

  async findByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity | null> {
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    const row = await query("user_identities").where({ provider, email }).first();
    return row ? this.toDomain(row) : null;
  }

  async findAllByProviderEmail(provider: string, email: string, transaction?: DatabaseTransactionContext): Promise<UserIdentity[]> {
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    const rows = await query('user_identities').where({ provider, email }).orderBy('createdAt', 'asc');
    return rows.map(row => this.toDomain(row));
  }

  async findByUserId(userId: string): Promise<UserIdentity[]> {
    const rows = await this.knexClient("user_identities").where({ userId }).orderBy("createdAt", "asc");
    return rows.map((row: any) => this.toDomain(row));
  }

  async save(identity: UserIdentity, transaction?: DatabaseTransactionContext): Promise<void> {
    assertProviderIdentityNamespace(identity.provider, identity.providerNamespace);
    const payload = this.toPersistence(identity);
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    try {
      const updated = await query("user_identities")
        .where({
          id: identity.id,
          userId: identity.userId,
          provider: identity.provider,
          providerNamespace: identity.providerNamespace,
          providerUserId: identity.providerUserId,
        })
        .update(this.mutablePersistence(identity));
      if (updated === 1) return;

      const existingId = await query("user_identities").where({ id: identity.id }).first("id");
      if (existingId) throw new Error("User identity ownership cannot be changed");
      await query("user_identities").insert({ ...payload, id: identity.id || uuidv4() });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new IdentityLinkConflictError(identity.provider, 'identity', {
          cause: error instanceof Error ? error : undefined,
        });
      }
      throw error;
    }
  }

  async transferOwnership(identity: UserIdentity, expectedUserId: string): Promise<UserIdentity | null> {
    return this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);
      const sourceIsOwner = await isOwner(trx, expectedUserId);
      const rows = await trx("user_identities")
        .where({
          id: identity.id,
          userId: expectedUserId,
          provider: identity.provider,
          providerNamespace: identity.providerNamespace,
          providerUserId: identity.providerUserId,
        })
        .update({
          userId: identity.userId,
          ...this.mutablePersistence(identity),
        })
        .returning("*");
      if (sourceIsOwner && rows.length > 0) {
        await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
      }
      return rows[0] ? this.toDomain(rows[0]) : null;
    });
  }

  async delete(identityId: string): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);
      const identity = await trx('user_identities').where({ id: identityId }).first('userId');
      if (!identity) return;
      const owner = await isOwner(trx, identity.userId);
      await trx('user_identities').where({ id: identityId }).del();
      if (owner) await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
    });
  }

  private toDomain(row: any): UserIdentity {
    assertProviderIdentityNamespace(String(row.provider), String(row.providerNamespace));
    return {
      id: row.id,
      userId: row.userId,
      provider: row.provider,
      providerNamespace: row.providerNamespace,
      providerUserId: row.providerUserId,
      providerUsername: row.providerUsername ?? undefined,
      providerDisplayName: row.providerDisplayName ?? undefined,
      email: row.email ?? undefined,
      passwordHash: row.passwordHash ?? undefined,
      verifiedAt: row.verifiedAt ? new Date(row.verifiedAt) : undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toPersistence(identity: UserIdentity) {
    return {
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
    };
  }

  private mutablePersistence(identity: UserIdentity) {
    return {
      providerUsername: identity.providerUsername,
      providerDisplayName: identity.providerDisplayName,
      email: identity.email,
      passwordHash: identity.passwordHash,
      verifiedAt: identity.verifiedAt,
      updatedAt: identity.updatedAt,
    };
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number; message?: string };
  return candidate.code === "23505"
    || candidate.code === "SQLITE_CONSTRAINT_UNIQUE"
    || candidate.errno === 2067
    || /unique constraint|unique failed/i.test(candidate.message ?? "");
}
