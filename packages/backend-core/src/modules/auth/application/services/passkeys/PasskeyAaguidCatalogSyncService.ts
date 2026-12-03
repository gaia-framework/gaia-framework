export interface PasskeyAaguidCatalogSyncSummary {
  metadataEnabled: boolean;
  forced: boolean;
  upsertedEntries: number;
  fetchedMds: boolean;
  fetchedConvenience: boolean;
  skippedMdsByNextUpdate: boolean;
  skippedConvenienceNotModified: boolean;
  mdsError?: string;
  convenienceError?: string;
}

export interface PasskeyAaguidCatalogSyncService {
  syncAll(options?: { force?: boolean; abortSignal?: AbortSignal }): Promise<PasskeyAaguidCatalogSyncSummary>;
}
