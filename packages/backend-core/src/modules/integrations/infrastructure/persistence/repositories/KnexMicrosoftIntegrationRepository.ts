import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { encrypt, decrypt } from '../../../../../shared/utils/crypto.js';
import type { MicrosoftIntegrationRepository } from '../../../domain/ports/repositories/MicrosoftIntegrationRepository.js';
import type {
  MicrosoftAccount,
  MicrosoftCacheLease,
  MicrosoftOAuthTransaction,
  MicrosoftDownloadReference,
} from '../../../domain/models/MicrosoftIntegration.js';
import type {
  MicrosoftCapability,
  MicrosoftService,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { microsoftGrantedCapabilities } from '../../../domain/models/MicrosoftCapabilities.js';

const ACCOUNTS = 'microsoft_integration_accounts';

@injectable()
export class KnexMicrosoftIntegrationRepository implements MicrosoftIntegrationRepository {
  constructor(
    @inject(SharedTypes.KnexClient) private readonly knex: Knex,
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  private key(): Buffer {
    return Buffer.from(this.config.getString('integrations.oauthTokenEncryptionKey'), 'hex');
  }

  async getAccount(
    userId: string,
    providerAccountId: string,
  ): Promise<MicrosoftAccount | undefined> {
    const row = await this.knex(ACCOUNTS).where({ userId, providerAccountId }).first();

    return row ? account(row) : undefined;
  }

  async listAccounts(userId: string): Promise<MicrosoftAccount[]> {
    return (await this.knex(ACCOUNTS).where({ userId }).orderBy('providerAccountId')).map(account);
  }

  async saveAuthorizedAccount(
    value: Omit<MicrosoftAccount, 'version' | 'cacheVersion'>,
    serializedCache: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const data = {
      ...value,
      enabledCapabilities: JSON.stringify(value.enabledCapabilities),
      grantedScopes: JSON.stringify(value.grantedScopes),
      encryptedCache: JSON.stringify(encrypt(serializedCache, this.key())),
    };

    if (expectedVersion === undefined) {
      const rows = await this.knex(ACCOUNTS)
        .insert({ ...data, version: 0, cacheVersion: 0 })
        .onConflict(['userId', 'providerAccountId'])
        .ignore()
        .returning('providerAccountId');

      return rows.length === 1;
    }
    // Reconnect invalidates any existing cache lease; stale cache writers lose their CAS.
    return (
      (await this.knex(ACCOUNTS)
        .where({
          userId: value.userId,
          providerAccountId: value.providerAccountId,
          version: expectedVersion,
        })
        .update({
          ...data,
          version: expectedVersion + 1,
          cacheVersion: this.knex.raw('?? + 1', ['cacheVersion']),
          cacheLeaseOwner: null,
          cacheLeaseExpiresAt: null,
        })) === 1
    );
  }

  async setPolicy(
    userId: string,
    providerAccountId: string,
    capabilities: MicrosoftCapability[],
    expectedVersion: number,
  ): Promise<boolean> {
    return this.knex.transaction(async (trx) => {
      const updated = await trx(ACCOUNTS)
        .where({ userId, providerAccountId, version: expectedVersion })
        .update({
          enabledCapabilities: JSON.stringify(capabilities),
          version: expectedVersion + 1,
          cacheLeaseOwner: null,
          cacheLeaseExpiresAt: null,
        });
      if (updated !== 1) return false;

      for (const service of ['outlook', 'onedrive', 'calendar', 'contacts'] as const) {
        if (!capabilities.some((capability) => capability.startsWith(`${service}.`)))
          await trx('microsoft_integration_defaults')
            .where({ userId, providerAccountId, service })
            .delete();
      }

      return true;
    });
  }

  async setPreferredCalendar(
    userId: string,
    providerAccountId: string,
    calendarId: string,
    expectedVersion: number,
  ): Promise<boolean> {
    return (
      (await this.knex(ACCOUNTS)
        .where({ userId, providerAccountId, version: expectedVersion })
        .update({ preferredCalendarId: calendarId, version: expectedVersion + 1 })) === 1
    );
  }

  async removeAccount(userId: string, providerAccountId: string): Promise<void> {
    await this.knex.transaction(async (trx) => {
      await trx('microsoft_integration_defaults').where({ userId, providerAccountId }).delete();
      await trx('microsoft_integration_downloads').where({ userId, providerAccountId }).delete();
      await trx(ACCOUNTS).where({ userId, providerAccountId }).delete();
    });
  }

  async defaults(userId: string): Promise<Partial<Record<MicrosoftService, string>>> {
    return Object.fromEntries(
      (await this.knex('microsoft_integration_defaults').where({ userId })).map((row) => [
        row.service,
        row.providerAccountId,
      ]),
    );
  }

  async setDefault(
    userId: string,
    service: MicrosoftService,
    providerAccountId: string,
    ifAbsent = false,
  ): Promise<void> {
    await this.knex.transaction(async (trx) => {
      await trx(ACCOUNTS)
        .where({ userId, providerAccountId })
        .update({ version: trx.ref('version') });
      const row = await trx(ACCOUNTS).where({ userId, providerAccountId }).first();

      const current = row ? account(row) : undefined;

      if (
        !current ||
        current.reconnectRequired ||
        !current.enabledCapabilities.some(
          (capability) =>
            capability.startsWith(`${service}.`) &&
            microsoftGrantedCapabilities(current.grantedScopes).includes(capability),
        )
      ) {
        throw new AppError(409, 'Enable the Microsoft service first.', {
          code: 'microsoft_capability_disabled',
        });
      }

      const query = trx('microsoft_integration_defaults')
        .insert({ userId, service, providerAccountId })
        .onConflict(['userId', 'service']);

      if (ifAbsent) await query.ignore();
      else await query.merge({ providerAccountId });
    });
  }

  async acquireCacheLease(
    userId: string,
    providerAccountId: string,
    owner: string,
    expiresAt: number,
  ): Promise<MicrosoftCacheLease | undefined> {
    const updated = await this.knex(ACCOUNTS)
      .where({ userId, providerAccountId })
      .andWhere((builder) =>
        builder.whereNull('cacheLeaseOwner').orWhere('cacheLeaseExpiresAt', '<=', Date.now()),
      )
      .update({ cacheLeaseOwner: owner, cacheLeaseExpiresAt: expiresAt });
    if (updated !== 1) return undefined;

    const row = await this.knex(ACCOUNTS)
      .where({ userId, providerAccountId, cacheLeaseOwner: owner })
      .where('cacheLeaseExpiresAt', '>', Date.now())
      .first();

    return row
      ? {
        owner,
        cacheVersion: Number(row.cacheVersion),
        serializedCache: decrypt(JSON.parse(row.encryptedCache), this.key()),
      }
      : undefined;
  }

  async renewCacheLease(
    userId: string,
    providerAccountId: string,
    owner: string,
    expiresAt: number,
  ): Promise<boolean> {
    return (
      (await this.knex(ACCOUNTS)
        .where({ userId, providerAccountId, cacheLeaseOwner: owner })
        .where('cacheLeaseExpiresAt', '>', Date.now())
        .update({ cacheLeaseExpiresAt: expiresAt })) === 1
    );
  }

  async persistCache(
    userId: string,
    providerAccountId: string,
    lease: MicrosoftCacheLease,
    serializedCache: string,
    scopes: string[],
  ): Promise<boolean> {
    return (
      (await this.knex(ACCOUNTS)
        .where({
          userId,
          providerAccountId,
          cacheLeaseOwner: lease.owner,
          cacheVersion: lease.cacheVersion,
        })
        .where('cacheLeaseExpiresAt', '>', Date.now())
        .update({
          encryptedCache: JSON.stringify(encrypt(serializedCache, this.key())),
          grantedScopes: JSON.stringify(scopes),
          cacheVersion: lease.cacheVersion + 1,
        })) === 1
    );
  }

  async releaseCacheLease(userId: string, providerAccountId: string, owner: string): Promise<void> {
    await this.knex(ACCOUNTS)
      .where({ userId, providerAccountId, cacheLeaseOwner: owner })
      .update({ cacheLeaseOwner: null, cacheLeaseExpiresAt: null });
  }

  async markReconnect(userId: string, providerAccountId: string, owner: string): Promise<void> {
    await this.knex(ACCOUNTS)
      .where({ userId, providerAccountId, cacheLeaseOwner: owner })
      .where('cacheLeaseExpiresAt', '>', Date.now())
      .update({ reconnectRequired: true });
  }

  async createTransaction(value: MicrosoftOAuthTransaction): Promise<void> {
    await this.knex('microsoft_oauth_transactions')
      .where('expiresAt', '<', Date.now() - 86_400_000)
      .delete();
    await this.knex('microsoft_oauth_transactions').insert(value);
  }

  async getTransaction(
    userId: string,
    txnId: string,
  ): Promise<MicrosoftOAuthTransaction | undefined> {
    const row = await this.knex('microsoft_oauth_transactions').where({ userId, txnId }).first();

    return row
      ? {
        ...row,
        expiresAt: Number(row.expiresAt),
        ...(row.status === 'pending' && Number(row.expiresAt) <= Date.now()
          ? { status: 'failed', error: 'expired' }
          : {}),
      }
      : undefined;
  }

  async finishTransaction(
    userId: string,
    txnId: string,
    status: 'connected' | 'failed',
    providerAccountId?: string,
    error?: string,
  ): Promise<void> {
    await this.knex('microsoft_oauth_transactions')
      .where({ userId, txnId, status: 'pending' })
      .update({ status, providerAccountId: providerAccountId ?? null, error: error ?? null });
  }

  async createDownload(value: MicrosoftDownloadReference): Promise<void> {
    await this.knex('microsoft_integration_downloads')
      .where('expiresAt', '<=', Date.now())
      .delete();
    await this.knex('microsoft_integration_downloads').insert({
      ...value,
      resource: JSON.stringify(value.resource),
    });
  }

  async getDownload(userId: string, id: string): Promise<MicrosoftDownloadReference | undefined> {
    const row = await this.knex('microsoft_integration_downloads')
      .where({ userId, id })
      .where('expiresAt', '>', Date.now())
      .first();

    return row
      ? { ...row, resource: JSON.parse(row.resource), expiresAt: Number(row.expiresAt) }
      : undefined;
  }
}

function account(row: Record<string, unknown>): MicrosoftAccount {
  return {
    userId: String(row.userId),
    providerAccountId: String(row.providerAccountId),
    tenantId: String(row.tenantId),
    localAccountId: String(row.localAccountId),
    homeAccountId: String(row.homeAccountId),
    username: String(row.username),
    displayName: typeof row.displayName === 'string' ? row.displayName : undefined,
    accountKind: row.accountKind === 'personal' ? 'personal' : 'organization',
    enabledCapabilities: JSON.parse(String(row.enabledCapabilities)),
    grantedScopes: JSON.parse(String(row.grantedScopes)),
    preferredCalendarId:
      typeof row.preferredCalendarId === 'string' ? row.preferredCalendarId : undefined,
    reconnectRequired: Boolean(row.reconnectRequired),
    version: Number(row.version),
    cacheVersion: Number(row.cacheVersion),
  };
}
