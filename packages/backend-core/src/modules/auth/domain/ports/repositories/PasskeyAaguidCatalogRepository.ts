import {
  PasskeyAaguidCatalogEntry,
  PasskeyAaguidCatalogSyncState,
  UpsertPasskeyAaguidCatalogEntry,
  UpsertPasskeyAaguidCatalogSyncState,
} from '../../models/PasskeyAaguidCatalogEntry.js';

export interface PasskeyAaguidCatalogRepository {
  findByAaguid(aaguid: string): Promise<PasskeyAaguidCatalogEntry | null>;
  findByAaguids(aaguids: string[]): Promise<PasskeyAaguidCatalogEntry[]>;
  upsertMany(entries: UpsertPasskeyAaguidCatalogEntry[]): Promise<void>;
  getSyncState(sourceKey: string): Promise<PasskeyAaguidCatalogSyncState | null>;
  saveSyncState(state: UpsertPasskeyAaguidCatalogSyncState): Promise<void>;
}