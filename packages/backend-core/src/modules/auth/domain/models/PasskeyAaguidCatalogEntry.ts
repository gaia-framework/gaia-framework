export interface PasskeyAaguidCatalogEntry {
  aaguid: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  description?: string;
  rawMetadataStatement?: Record<string, unknown>;
  rawConvenienceDetails?: Record<string, unknown>;
  lastSeenInMdsAt?: Date | null;
  lastSeenInConvenienceAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PasskeyAaguidCatalogSyncState {
  sourceKey: string;
  etag?: string;
  blobNumber?: number;
  nextUpdateAt?: Date | null;
  lastAttemptedAt?: Date | null;
  lastSuccessfulSyncAt?: Date | null;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertPasskeyAaguidCatalogEntry {
  aaguid: string;
  vendorName?: string;
  authenticatorName?: string;
  providerIcon?: string;
  providerLogoLight?: string;
  providerLogoDark?: string;
  description?: string;
  rawMetadataStatement?: Record<string, unknown>;
  rawConvenienceDetails?: Record<string, unknown>;
  lastSeenInMdsAt?: Date | null;
  lastSeenInConvenienceAt?: Date | null;
}

export interface UpsertPasskeyAaguidCatalogSyncState {
  sourceKey: string;
  etag?: string;
  blobNumber?: number;
  nextUpdateAt?: Date | null;
  lastAttemptedAt?: Date | null;
  lastSuccessfulSyncAt?: Date | null;
  lastError?: string | null;
}