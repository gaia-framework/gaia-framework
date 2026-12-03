import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import { UserAuthenticator } from '../../../../domain/models/UserAuthenticator.js';
import { UserAuthenticatorDao } from '../UserAuthenticatorDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import {
  assertActiveSignInCapableOwner,
  isOwner,
  lockOwnerBootstrap,
} from '../../owner/OwnerAuthorityPersistence.js';
import type { OwnerSignInCapabilities } from '../../../../domain/models/OwnerBootstrap.js';
import UserTypes from '../../../di/types.js';

@injectable()
export class KnexUserAuthenticatorDao implements UserAuthenticatorDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(UserTypes.OwnerSignInCapabilities)
    private readonly signInCapabilities: OwnerSignInCapabilities,
  ) {
    this.knexClient = knexClient;
  }

  async findById(authenticatorId: string): Promise<UserAuthenticator | null> {
    const row = await this.knexClient('user_authenticators').where({ id: authenticatorId }).first();
    return row ? this.toDomain(row) : null;
  }

  async findByCredentialId(credentialId: string): Promise<UserAuthenticator | null> {
    const row = await this.knexClient('user_authenticators').where({ credentialId }).first();
    return row ? this.toDomain(row) : null;
  }

  async findByUserId(userId: string): Promise<UserAuthenticator[]> {
    const rows = await this.knexClient('user_authenticators').where({ userId }).orderBy('createdAt', 'asc');
    return rows.map((row: any) => this.toDomain(row));
  }

  async findActiveByUserId(userId: string): Promise<UserAuthenticator[]> {
    const rows = await this.knexClient('user_authenticators')
      .where({ userId })
      .whereNull('revokedAt')
      .orderBy('createdAt', 'asc');
    return rows.map((row: any) => this.toDomain(row));
  }

  async save(authenticator: UserAuthenticator): Promise<void> {
    const payload = this.toPersistence(authenticator);
    const {
      id: _id,
      userId: _userId,
      type: _type,
      credentialId: _credentialId,
      signCount,
      createdAt: _createdAt,
      updatedAt,
      lastUsedAt,
      revokedAt: _revokedAt,
      ...mutablePayload
    } = payload;
    const updated = await this.knexClient('user_authenticators')
      .where({ id: authenticator.id, userId: authenticator.userId })
      .whereNull('revokedAt')
      .update({
        ...mutablePayload,
        signCount: this.knexClient.raw(
          'CASE WHEN COALESCE("signCount", 0) < ? THEN ? ELSE "signCount" END',
          [signCount ?? 0, signCount ?? 0],
        ),
        lastUsedAt: lastUsedAt === null || lastUsedAt === undefined
          ? this.knexClient.ref('lastUsedAt')
          : this.knexClient.raw(
              'CASE WHEN "lastUsedAt" IS NULL OR "lastUsedAt" < ? THEN ? ELSE "lastUsedAt" END',
              [lastUsedAt, lastUsedAt],
            ),
        updatedAt: this.knexClient.raw(
          'CASE WHEN "updatedAt" < ? THEN ? ELSE "updatedAt" END',
          [updatedAt, updatedAt],
        ),
      });
    if (updated === 1) return;
    const existing = await this.knexClient('user_authenticators').where({ id: authenticator.id }).first();
    if (existing) {
      if (existing.userId !== authenticator.userId) {
        throw new Error('Authenticator ownership cannot be changed');
      }
      throw new Error('Revoked authenticator cannot be updated');
    }
    try {
      await this.knexClient('user_authenticators').insert({ ...payload, id: authenticator.id || uuidv4() });
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new Error('Authenticator credential is already registered', { cause: error });
      throw error;
    }
  }

  async recordPasskeyUse(authenticatorId: string, input: { signCount: number; backedUp?: boolean; deviceType?: string; usedAt: Date }): Promise<boolean> {
    const mutableMetadata = {
      ...(input.backedUp === undefined ? {} : { backedUp: input.backedUp }),
      ...(input.deviceType === undefined ? {} : { deviceType: input.deviceType }),
    };
    const updated = await this.knexClient('user_authenticators')
      .where({ id: authenticatorId, type: 'webauthn' })
      .whereNull('revokedAt')
      .update({
        signCount: this.knexClient.raw('CASE WHEN COALESCE("signCount", 0) < ? THEN ? ELSE "signCount" END', [input.signCount, input.signCount]),
        ...mutableMetadata,
        lastUsedAt: this.knexClient.raw('CASE WHEN "lastUsedAt" IS NULL OR "lastUsedAt" < ? THEN ? ELSE "lastUsedAt" END', [input.usedAt, input.usedAt]),
        updatedAt: this.knexClient.raw('CASE WHEN "updatedAt" < ? THEN ? ELSE "updatedAt" END', [input.usedAt, input.usedAt]),
      });
    return updated === 1;
  }

  async revoke(authenticatorId: string, revokedAt: Date): Promise<void> {
    await this.knexClient.transaction(async trx => {
      await lockOwnerBootstrap(trx);
      const authenticator = await trx('user_authenticators')
        .where({ id: authenticatorId })
        .first('userId', 'type', 'revokedAt');
      if (!authenticator) return;
      const owner = authenticator.type === 'webauthn'
        && !authenticator.revokedAt
        && await isOwner(trx, authenticator.userId);
      await trx('user_authenticators').where({ id: authenticatorId }).update({
        revokedAt,
        updatedAt: revokedAt,
      });
      if (owner) await assertActiveSignInCapableOwner(trx, this.signInCapabilities);
    });
  }

  private toDomain(row: any): UserAuthenticator {
    return {
      id: row.id,
      userId: row.userId,
      type: row.type,
      provider: row.provider ?? undefined,
      credentialId: row.credentialId ?? undefined,
      publicKey: row.publicKey ?? undefined,
      signCount: Number(row.signCount ?? 0),
      transports: row.transports
        ? typeof row.transports === 'string'
          ? JSON.parse(row.transports)
          : row.transports
        : undefined,
      aaguid: row.aaguid ?? undefined,
      nickname: row.nickname ?? undefined,
      backedUp: row.backedUp ?? undefined,
      deviceType: row.deviceType ?? undefined,
      verifiedAt: row.verifiedAt ? new Date(row.verifiedAt) : null,
      secretEncrypted: row.secretEncrypted ?? undefined,
      totpAlgorithm: row.totpAlgorithm ?? undefined,
      totpDigits: row.totpDigits ?? undefined,
      totpPeriodSeconds: row.totpPeriodSeconds ?? undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt) : null,
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
    };
  }

  private toPersistence(authenticator: UserAuthenticator) {
    return {
      id: authenticator.id,
      userId: authenticator.userId,
      type: authenticator.type,
      provider: authenticator.provider,
      credentialId: authenticator.credentialId,
      publicKey: authenticator.publicKey,
      signCount: authenticator.signCount ?? 0,
      transports: authenticator.transports ? JSON.stringify(authenticator.transports) : null,
      aaguid: authenticator.aaguid,
      nickname: authenticator.nickname,
      backedUp: authenticator.backedUp,
      deviceType: authenticator.deviceType,
      verifiedAt: authenticator.verifiedAt,
      secretEncrypted: authenticator.secretEncrypted,
      totpAlgorithm: authenticator.totpAlgorithm,
      totpDigits: authenticator.totpDigits,
      totpPeriodSeconds: authenticator.totpPeriodSeconds,
      createdAt: authenticator.createdAt,
      updatedAt: authenticator.updatedAt,
      lastUsedAt: authenticator.lastUsedAt,
      revokedAt: authenticator.revokedAt,
    };
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number; message?: string };
  return candidate.code === '23505'
    || candidate.code === 'SQLITE_CONSTRAINT_UNIQUE'
    || candidate.errno === 2067
    || /unique constraint|unique failed/i.test(candidate.message ?? '');
}
