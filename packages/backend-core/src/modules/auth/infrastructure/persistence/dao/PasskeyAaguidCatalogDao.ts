import {
  PasskeyAaguidCatalogEntry,
  PasskeyAaguidCatalogSyncState,
  UpsertPasskeyAaguidCatalogEntry,
  UpsertPasskeyAaguidCatalogSyncState,
} from '../../../domain/models/PasskeyAaguidCatalogEntry.js';

export interface PasskeyAaguidCatalogDao {
  findByAaguid(aaguid: string): Promise<PasskeyAaguidCatalogEntry | null>;
  findByAaguids(aaguids: string[]): Promise<PasskeyAaguidCatalogEntry[]>;
  upsertMany(entries: UpsertPasskeyAaguidCatalogEntry[]): Promise<void>;
  getSyncState(sourceKey: string): Promise<PasskeyAaguidCatalogSyncState | null>;
  saveSyncState(state: UpsertPasskeyAaguidCatalogSyncState): Promise<void>;
}