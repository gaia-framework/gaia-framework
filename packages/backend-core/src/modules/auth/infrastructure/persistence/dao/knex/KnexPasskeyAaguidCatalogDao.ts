import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import {
  PasskeyAaguidCatalogEntry,
  PasskeyAaguidCatalogSyncState,
  UpsertPasskeyAaguidCatalogEntry,
  UpsertPasskeyAaguidCatalogSyncState,
} from '../../../../domain/models/PasskeyAaguidCatalogEntry.js';
import { PasskeyAaguidCatalogDao } from '../PasskeyAaguidCatalogDao.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';

const ENTRY_TABLE = 'passkey_aaguid_catalog';
const SYNC_STATE_TABLE = 'passkey_aaguid_catalog_sync_state';

@injectable()
export class KnexPasskeyAaguidCatalogDao implements PasskeyAaguidCatalogDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async findByAaguid(aaguid: string): Promise<PasskeyAaguidCatalogEntry | null> {
    const row = await this.knexClient(ENTRY_TABLE).where({ aaguid }).first();
    return row ? this.toEntry(row) : null;
  }

  async findByAaguids(aaguids: string[]): Promise<PasskeyAaguidCatalogEntry[]> {
    if (aaguids.length === 0) {
      return [];
    }

    const rows: any[] = [];
    for (let index = 0; index < aaguids.length; index += 250) {
      const batch = aaguids.slice(index, index + 250);
      rows.push(...await this.knexClient(ENTRY_TABLE).whereIn('aaguid', batch));
    }

    return rows.map((row) => this.toEntry(row));
  }

  async upsertMany(entries: UpsertPasskeyAaguidCatalogEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    const now = new Date();

    for (let index = 0; index < entries.length; index += 100) {
      const batch = entries.slice(index, index + 100).map((entry) => ({
        aaguid: entry.aaguid,
        vendorName: entry.vendorName ?? null,
        authenticatorName: entry.authenticatorName ?? null,
        providerIcon: entry.providerIcon ?? null,
        providerLogoLight: entry.providerLogoLight ?? null,
        providerLogoDark: entry.providerLogoDark ?? null,
        description: entry.description ?? null,
        rawMetadataStatement: entry.rawMetadataStatement ? JSON.stringify(entry.rawMetadataStatement) : null,
        rawConvenienceDetails: entry.rawConvenienceDetails ? JSON.stringify(entry.rawConvenienceDetails) : null,
        lastSeenInMdsAt: entry.lastSeenInMdsAt ?? null,
        lastSeenInConvenienceAt: entry.lastSeenInConvenienceAt ?? null,
        updatedAt: now,
        createdAt: now,
      }));

      await this.knexClient(ENTRY_TABLE)
        .insert(batch)
        .onConflict('aaguid')
        .merge([
          'vendorName',
          'authenticatorName',
          'providerIcon',
          'providerLogoLight',
          'providerLogoDark',
          'description',
          'rawMetadataStatement',
          'rawConvenienceDetails',
          'lastSeenInMdsAt',
          'lastSeenInConvenienceAt',
          'updatedAt',
        ]);
    }
  }

  async getSyncState(sourceKey: string): Promise<PasskeyAaguidCatalogSyncState | null> {
    const row = await this.knexClient(SYNC_STATE_TABLE).where({ sourceKey }).first();
    return row ? this.toSyncState(row) : null;
  }

  async saveSyncState(state: UpsertPasskeyAaguidCatalogSyncState): Promise<void> {
    const now = new Date();

    await this.knexClient(SYNC_STATE_TABLE)
      .insert({
        sourceKey: state.sourceKey,
        etag: state.etag ?? null,
        blobNumber: state.blobNumber ?? null,
        nextUpdateAt: state.nextUpdateAt ?? null,
        lastAttemptedAt: state.lastAttemptedAt ?? null,
        lastSuccessfulSyncAt: state.lastSuccessfulSyncAt ?? null,
        lastError: state.lastError ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict('sourceKey')
      .merge({
        etag: state.etag ?? null,
        blobNumber: state.blobNumber ?? null,
        nextUpdateAt: state.nextUpdateAt ?? null,
        lastAttemptedAt: state.lastAttemptedAt ?? null,
        lastSuccessfulSyncAt: state.lastSuccessfulSyncAt ?? null,
        lastError: state.lastError ?? null,
        updatedAt: now,
      });
  }

  private toEntry(row: any): PasskeyAaguidCatalogEntry {
    return {
      aaguid: row.aaguid,
      vendorName: row.vendorName ?? undefined,
      authenticatorName: row.authenticatorName ?? undefined,
      providerIcon: row.providerIcon ?? undefined,
      providerLogoLight: row.providerLogoLight ?? undefined,
      providerLogoDark: row.providerLogoDark ?? undefined,
      description: row.description ?? undefined,
      rawMetadataStatement: this.parseOptionalJson(row.rawMetadataStatement),
      rawConvenienceDetails: this.parseOptionalJson(row.rawConvenienceDetails),
      lastSeenInMdsAt: row.lastSeenInMdsAt ? new Date(row.lastSeenInMdsAt) : null,
      lastSeenInConvenienceAt: row.lastSeenInConvenienceAt ? new Date(row.lastSeenInConvenienceAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toSyncState(row: any): PasskeyAaguidCatalogSyncState {
    return {
      sourceKey: row.sourceKey,
      etag: row.etag ?? undefined,
      blobNumber: row.blobNumber ?? undefined,
      nextUpdateAt: row.nextUpdateAt ? new Date(row.nextUpdateAt) : null,
      lastAttemptedAt: row.lastAttemptedAt ? new Date(row.lastAttemptedAt) : null,
      lastSuccessfulSyncAt: row.lastSuccessfulSyncAt ? new Date(row.lastSuccessfulSyncAt) : null,
      lastError: row.lastError ?? null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private parseOptionalJson(value: unknown): Record<string, unknown> | undefined {
    if (typeof value !== 'string' || value.length === 0) {
      return undefined;
    }

    return JSON.parse(value) as Record<string, unknown>;
  }
}