import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { GoogleIntegrationRepository } from '../../../domain/ports/repositories/GoogleIntegrationRepository.js';
import type { GoogleAccountPolicy, GoogleDownloadReference, GoogleOAuthTransaction } from '../../../domain/models/GoogleIntegration.js';
import type { GoogleCapability, GoogleService } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class KnexGoogleIntegrationRepository implements GoogleIntegrationRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async getAccount(userId: string, providerAccountId: string): Promise<GoogleAccountPolicy | undefined> {
    const row = await this.knex('google_integration_accounts').where({ userId, providerAccountId }).first();

    return row ? {
      ...row,
      enabledCapabilities: JSON.parse(row.enabledCapabilities),
      revocationPending: Boolean(row.revocationPending)
    } : undefined;
  }

  async listAccounts(userId: string): Promise<GoogleAccountPolicy[]> {
    const rows = await this.knex('google_integration_accounts').where({ userId }).orderBy('providerAccountId');

    return rows.map(row => ({
      ...row,
      enabledCapabilities: JSON.parse(row.enabledCapabilities),
      revocationPending: Boolean(row.revocationPending)
    }));
  }

  async saveAccount(
    userId: string,
    providerAccountId: string,
    capabilities: GoogleCapability[],
    expectedVersion?: number
  ): Promise<boolean> {
    const enabledCapabilities = JSON.stringify(capabilities);

    if (expectedVersion !== undefined) {
      return this.knex.transaction(async transaction => {
        const updated = await transaction('google_integration_accounts').where({ userId, providerAccountId, version: expectedVersion })
          .update({ enabledCapabilities, version: expectedVersion + 1 });
        if (updated !== 1) return false;

        const enabled = capabilities.map(capability => capability.split('.')[0]);
        await transaction('google_integration_defaults').where({ userId, providerAccountId })
          .whereNotIn('service', enabled).delete();

        return true;
      });
    }

    const rows = await this.knex('google_integration_accounts').insert({ userId, providerAccountId, enabledCapabilities, version: 0 })
      .onConflict(['userId', 'providerAccountId']).ignore().returning('providerAccountId');

    return rows.length === 1;
  }

  async removeAccount(userId: string, providerAccountId: string): Promise<void> {
    await this.knex('google_integration_accounts').where({ userId, providerAccountId }).delete();
  }

  async beginDisconnect(userId: string, providerAccountId: string, expectedVersion: number): Promise<boolean> {
    return this.knex.transaction(async transaction => {
      const updated = await transaction('google_integration_accounts').where({ userId, providerAccountId, version: expectedVersion })
        .update({ enabledCapabilities: '[]', revocationPending: true, version: expectedVersion + 1 });
      if (updated !== 1) return false;

      await transaction('google_integration_defaults').where({ userId, providerAccountId }).delete();
      await transaction('google_integration_downloads').where({ userId, providerAccountId }).delete();

      return true;
    });
  }

  async defaults(userId: string): Promise<Partial<Record<GoogleService, string>>> {
    const rows = await this.knex('google_integration_defaults').where({ userId });

    return Object.fromEntries(rows.map(row => [row.service, row.providerAccountId]));
  }

  async setDefault(userId: string, service: GoogleService, providerAccountId: string, ifAbsent = false): Promise<void> {
    await this.knex.transaction(async transaction => {
      // A no-op write locks the policy on PostgreSQL and SQLite before eligibility is read.
      // Disconnect takes the same write lock before suspending authority and removing defaults.
      const locked = await transaction('google_integration_accounts')
        .where({ userId, providerAccountId, revocationPending: false })
        .update({ version: transaction.ref('version') });
      const account = locked === 1
        ? await transaction('google_integration_accounts').where({ userId, providerAccountId }).first()
        : undefined;

      if (!account || !(JSON.parse(account.enabledCapabilities) as GoogleCapability[])
        .some(capability => capability.startsWith(`${service}.`))) {
        throw new AppError(409, 'Enable this Google service before selecting its default.', { code: 'google_capability_disabled' });
      }

      const query = transaction('google_integration_defaults').insert({ userId, service, providerAccountId })
        .onConflict(['userId', 'service']);

      if (ifAbsent) await query.ignore();
      else await query.merge({ providerAccountId });
    });
  }

  async createTransaction(transaction: GoogleOAuthTransaction): Promise<void> {
    await this.knex('google_oauth_transactions').where('expiresAt', '<', Date.now() - 86_400_000).delete();
    await this.knex('google_oauth_transactions').insert(transaction);
  }

  async getTransaction(userId: string, txnId: string): Promise<GoogleOAuthTransaction | undefined> {
    const row = await this.knex('google_oauth_transactions').where({ userId, txnId }).first();
    if (!row) return undefined;

    return {
      ...row,
      expiresAt: Number(row.expiresAt),
      ...(row.status === 'pending' && Number(row.expiresAt) <= Date.now()
        ? { status: 'failed', error: 'expired' } : {})
    };
  }

  async finishTransaction(
    userId: string,
    txnId: string,
    status: 'connected' | 'failed',
    providerAccountId?: string,
    error?: string
  ): Promise<void> {
    await this.knex('google_oauth_transactions').where({ userId, txnId, status: 'pending' })
      .update({ status, providerAccountId: providerAccountId ?? null, error: error ?? null });
  }

  async createDownload(reference: GoogleDownloadReference): Promise<void> {
    await this.knex('google_integration_downloads').where('expiresAt', '<=', Date.now()).delete();
    await this.knex('google_integration_downloads').insert({ ...reference, resource: JSON.stringify(reference.resource) });
  }

  async getDownload(userId: string, id: string): Promise<GoogleDownloadReference | undefined> {
    const row = await this.knex('google_integration_downloads').where({ userId, id }).where('expiresAt', '>', Date.now()).first();

    return row ? { ...row, resource: JSON.parse(row.resource), expiresAt: Number(row.expiresAt) } : undefined;
  }

  async getSend(userId: string, operationKey: string): ReturnType<GoogleIntegrationRepository['getSend']> {
    const row = await this.knex('google_send_operations').where({ userId, operationKey }).first();

    return row ? {
      digest: String(row.digest),
      status: String(row.status),
      result: row.result ? JSON.parse(row.result) as Record<string, unknown> : undefined,
    } : undefined;
  }

  async claimSend(
    userId: string,
    operationKey: string,
    digest: string
  ): ReturnType<GoogleIntegrationRepository['claimSend']> {
    const inserted = await this.knex('google_send_operations').insert({ userId, operationKey, digest, status: 'sending' })
      .onConflict(['userId', 'operationKey']).ignore().returning('operationKey');
    const row = await this.knex('google_send_operations').where({ userId, operationKey }).first();

    return {
      claimed: inserted.length === 1,
      digest: String(row.digest),
      status: String(row.status),
      result: row.result ? JSON.parse(row.result) as Record<string, unknown> : undefined
    };
  }

  async finishSend(
    userId: string,
    operationKey: string,
    status: 'sent' | 'unknown',
    result?: Record<string, unknown>
  ): Promise<void> {
    await this.knex('google_send_operations').where({ userId, operationKey, status: 'sending' })
      .update({ status, result: result ? JSON.stringify(result) : null });
  }
}
