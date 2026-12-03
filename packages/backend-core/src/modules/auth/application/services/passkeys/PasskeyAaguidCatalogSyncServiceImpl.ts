import { verifyMDSBlob } from '@simplewebauthn/server/helpers';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import AuthTypes from '../../../infrastructure/di/types.js';
import {
  UpsertPasskeyAaguidCatalogEntry,
} from '../../../domain/models/PasskeyAaguidCatalogEntry.js';
import { PasskeyAaguidCatalogRepository } from '../../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import { PasskeyAaguidCatalogSyncService, PasskeyAaguidCatalogSyncSummary } from './PasskeyAaguidCatalogSyncService.js';
import {
  listBuiltinPasskeyAaguidCatalogEntries,
  normalizePasskeyAaguid,
} from './PasskeyAaguidCatalogBuiltins.js';

type MetadataStatementRecord = Record<string, unknown> & {
  aaguid?: string;
  description?: string;
  icon?: string;
};

type ConvenienceDetails = {
  friendlyNames?: Record<string, string>;
  icon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
};

const MDS_SOURCE_KEY = 'fido-mds3';
const CONVENIENCE_SOURCE_KEY = 'fido-convenience';
const DEFAULT_MDS_URL = 'https://mds3.fidoalliance.org/';
const DEFAULT_CONVENIENCE_URL = 'https://c-mds.fidoalliance.org/';
const SAFE_DATA_URL_PATTERN = /^data:image\/(svg\+xml|png);base64,[a-z0-9+/=]+$/i;
const MAX_DATA_URL_LENGTH = 200_000;

@injectable()
export class PasskeyAaguidCatalogSyncServiceImpl implements PasskeyAaguidCatalogSyncService {
  constructor(
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(AuthTypes.PasskeyAaguidCatalogRepository)
    private readonly repository: PasskeyAaguidCatalogRepository,
  ) {}

  async syncAll(options: { force?: boolean; abortSignal?: AbortSignal } = {}): Promise<PasskeyAaguidCatalogSyncSummary> {
    const force = options.force === true;
    if (!(this.configService.getOptionalBoolean('auth.webauthn.metadata.enabled') ?? true)) {
      return {
        metadataEnabled: false,
        forced: force,
        upsertedEntries: 0,
        fetchedMds: false,
        fetchedConvenience: false,
        skippedMdsByNextUpdate: false,
        skippedConvenienceNotModified: false,
      };
    }

    const now = new Date();
    const upserts = new Map<string, UpsertPasskeyAaguidCatalogEntry>();

    this.applyBuiltins(upserts);
    options.abortSignal?.throwIfAborted();

    let fetchedMds = false;
    let skippedMdsByNextUpdate = false;
    let mdsError: string | undefined;
    let convenienceError: string | undefined;

    const mdsState = await this.repository.getSyncState(MDS_SOURCE_KEY);
    if (!force && mdsState?.nextUpdateAt && mdsState.nextUpdateAt > now) {
      skippedMdsByNextUpdate = true;
    } else {
      try {
        const mdsResult = await this.syncMds(upserts, mdsState?.etag, now);
        fetchedMds = mdsResult.fetched;
      } catch (error) {
        mdsError = error instanceof Error ? error.message : String(error);
        this.loggerService.warn('[PasskeyAaguidCatalogSyncService] FIDO MDS sync failed; continuing with remaining metadata sources', {
          error: mdsError,
        });
      }
    }

    const convenienceState = await this.repository.getSyncState(CONVENIENCE_SOURCE_KEY);
    options.abortSignal?.throwIfAborted();
    let fetchedConvenience = false;
    let skippedConvenienceNotModified = false;
    try {
      const convenienceResult = await this.syncConvenience(upserts, convenienceState?.blobNumber, convenienceState?.etag, now, force);
      fetchedConvenience = convenienceResult.fetched;
      skippedConvenienceNotModified = convenienceResult.notModified;
    } catch (error) {
      convenienceError = error instanceof Error ? error.message : String(error);
      this.loggerService.warn('[PasskeyAaguidCatalogSyncService] FIDO convenience metadata sync failed; continuing with cached or built-in metadata', {
        error: convenienceError,
      });
    }

    const entries = [...upserts.values()];
    options.abortSignal?.throwIfAborted();
    await this.repository.upsertMany(entries);

    this.loggerService.info('[PasskeyAaguidCatalogSyncService] Completed passkey metadata sync', {
      force,
      upsertedEntries: entries.length,
      fetchedMds,
      fetchedConvenience,
      skippedMdsByNextUpdate,
      skippedConvenienceNotModified,
      mdsError,
      convenienceError,
    });

    return {
      metadataEnabled: true,
      forced: force,
      upsertedEntries: entries.length,
      fetchedMds,
      fetchedConvenience,
      skippedMdsByNextUpdate,
      skippedConvenienceNotModified,
      mdsError,
      convenienceError,
    };
  }

  private applyBuiltins(upserts: Map<string, UpsertPasskeyAaguidCatalogEntry>): void {
    for (const entry of listBuiltinPasskeyAaguidCatalogEntries()) {
      upserts.set(entry.aaguid, {
        aaguid: entry.aaguid,
        vendorName: entry.vendorName,
        authenticatorName: entry.authenticatorName,
        providerIcon: entry.providerIcon,
        providerLogoLight: entry.providerLogoLight,
        providerLogoDark: entry.providerLogoDark,
      });
    }
  }

  private async syncMds(
    upserts: Map<string, UpsertPasskeyAaguidCatalogEntry>,
    etag: string | undefined,
    now: Date,
  ): Promise<{ fetched: boolean }> {
    const url = this.configService.getOptionalString('auth.webauthn.metadata.mdsUrl') ?? DEFAULT_MDS_URL;
    await this.repository.saveSyncState({
      sourceKey: MDS_SOURCE_KEY,
      etag,
      lastAttemptedAt: now,
    });

    const response = await fetch(url, {
      headers: etag ? { 'If-None-Match': etag } : undefined,
    });

    if (response.status === 304) {
      await this.repository.saveSyncState({
        sourceKey: MDS_SOURCE_KEY,
        etag,
        lastAttemptedAt: now,
        lastSuccessfulSyncAt: now,
      });
      return { fetched: false };
    }

    if (!response.ok) {
      const reason = `FIDO MDS download failed with status ${response.status}`;
      await this.repository.saveSyncState({
        sourceKey: MDS_SOURCE_KEY,
        etag,
        lastAttemptedAt: now,
        lastError: reason,
      });
      throw new Error(reason);
    }

    const blob = await response.text();
    const verified = await verifyMDSBlob(blob);
    const nextUpdateAt = verified.parsedNextUpdate;
    const nextEtag = response.headers.get('etag') ?? undefined;

    for (const statement of verified.statements as MetadataStatementRecord[]) {
      const aaguid = normalizePasskeyAaguid(statement.aaguid);
      if (!aaguid) {
        continue;
      }

      const existing = upserts.get(aaguid);
      upserts.set(aaguid, {
        aaguid,
        vendorName: existing?.vendorName,
        authenticatorName: existing?.authenticatorName ?? this.cleanText(statement.description),
        providerIcon: this.sanitizeDataUrl(statement.icon) ?? existing?.providerIcon,
        providerLogoLight: existing?.providerLogoLight,
        providerLogoDark: existing?.providerLogoDark,
        description: this.cleanText(statement.description),
        rawMetadataStatement: statement,
        rawConvenienceDetails: existing?.rawConvenienceDetails,
        lastSeenInMdsAt: now,
        lastSeenInConvenienceAt: existing?.lastSeenInConvenienceAt,
      });
    }

    await this.repository.saveSyncState({
      sourceKey: MDS_SOURCE_KEY,
      etag: nextEtag,
      blobNumber: verified.payload.no,
      nextUpdateAt,
      lastAttemptedAt: now,
      lastSuccessfulSyncAt: now,
      lastError: null,
    });

    return { fetched: true };
  }

  private async syncConvenience(
    upserts: Map<string, UpsertPasskeyAaguidCatalogEntry>,
    blobNumber: number | undefined,
    etag: string | undefined,
    now: Date,
    force: boolean,
  ): Promise<{ fetched: boolean; notModified: boolean }> {
    const url = new URL(this.configService.getOptionalString('auth.webauthn.metadata.convenienceUrl') ?? DEFAULT_CONVENIENCE_URL);
    if (!force && blobNumber !== undefined) {
      url.searchParams.set('localCopySerial', String(blobNumber));
    }

    await this.repository.saveSyncState({
      sourceKey: CONVENIENCE_SOURCE_KEY,
      etag,
      blobNumber,
      lastAttemptedAt: now,
    });

    const response = await fetch(url.toString(), {
      headers: etag ? { 'If-None-Match': etag } : undefined,
    });

    if (response.status === 304) {
      await this.repository.saveSyncState({
        sourceKey: CONVENIENCE_SOURCE_KEY,
        etag,
        blobNumber,
        lastAttemptedAt: now,
        lastSuccessfulSyncAt: now,
        lastError: null,
      });
      return { fetched: false, notModified: true };
    }

    if (!response.ok) {
      const reason = `FIDO convenience metadata download failed with status ${response.status}`;
      await this.repository.saveSyncState({
        sourceKey: CONVENIENCE_SOURCE_KEY,
        etag,
        blobNumber,
        lastAttemptedAt: now,
        lastError: reason,
      });
      throw new Error(reason);
    }

    const payload = await response.json() as Record<string, unknown> & { no?: number };
    const nextEtag = response.headers.get('etag') ?? undefined;
    const locale = (this.configService.getOptionalString('auth.webauthn.metadata.locale') ?? 'en-US').trim() || 'en-US';

    for (const [key, value] of Object.entries(payload)) {
      const aaguid = normalizePasskeyAaguid(key);
      if (!aaguid || !value || typeof value !== 'object') {
        continue;
      }

      const details = value as ConvenienceDetails & Record<string, unknown>;
      const existing = upserts.get(aaguid);
      upserts.set(aaguid, {
        aaguid,
        vendorName: existing?.vendorName,
        authenticatorName: existing?.authenticatorName ?? this.pickFriendlyName(details.friendlyNames, locale),
        providerIcon: this.sanitizeDataUrl(details.icon) ?? existing?.providerIcon,
        providerLogoLight: this.sanitizeDataUrl(details.providerLogoLight) ?? existing?.providerLogoLight,
        providerLogoDark: this.sanitizeDataUrl(details.providerLogoDark) ?? existing?.providerLogoDark,
        description: existing?.description,
        rawMetadataStatement: existing?.rawMetadataStatement,
        rawConvenienceDetails: details,
        lastSeenInMdsAt: existing?.lastSeenInMdsAt,
        lastSeenInConvenienceAt: now,
      });
    }

    await this.repository.saveSyncState({
      sourceKey: CONVENIENCE_SOURCE_KEY,
      etag: nextEtag,
      blobNumber: typeof payload.no === 'number' ? payload.no : blobNumber,
      lastAttemptedAt: now,
      lastSuccessfulSyncAt: now,
      lastError: null,
    });

    return { fetched: true, notModified: false };
  }

  private pickFriendlyName(friendlyNames: Record<string, string> | undefined, locale: string): string | undefined {
    if (!friendlyNames) {
      return undefined;
    }

    const exact = this.cleanText(friendlyNames[locale]);
    if (exact) {
      return exact;
    }

    const baseLocale = locale.split('-')[0];
    const partial = Object.entries(friendlyNames).find(([key]) => key === baseLocale || key.startsWith(`${baseLocale}-`));
    if (partial) {
      return this.cleanText(partial[1]);
    }

    return this.cleanText(friendlyNames['en-US'])
      ?? this.cleanText(friendlyNames.en)
      ?? this.cleanText(Object.values(friendlyNames)[0]);
  }

  private sanitizeDataUrl(value: string | undefined): string | undefined {
    const normalized = value?.trim();
    if (!normalized || normalized.length > MAX_DATA_URL_LENGTH) {
      return undefined;
    }

    return SAFE_DATA_URL_PATTERN.test(normalized) ? normalized : undefined;
  }

  private cleanText(value: string | undefined): string | undefined {
    const normalized = value?.trim();
    return normalized || undefined;
  }
}
