import { inject, injectable } from 'inversify';
import AuthTypes from '../../di/types.js';
import {
  PasskeyAaguidCatalogEntry,
  PasskeyAaguidCatalogSyncState,
  UpsertPasskeyAaguidCatalogEntry,
  UpsertPasskeyAaguidCatalogSyncState,
} from '../../../domain/models/PasskeyAaguidCatalogEntry.js';
import { PasskeyAaguidCatalogRepository } from '../../../domain/ports/repositories/PasskeyAaguidCatalogRepository.js';
import { PasskeyAaguidCatalogDao } from '../dao/PasskeyAaguidCatalogDao.js';

@injectable()
export class PasskeyAaguidCatalogRepositoryImpl implements PasskeyAaguidCatalogRepository {
  constructor(
    @inject(AuthTypes.PasskeyAaguidCatalogDao)
    private readonly dao: PasskeyAaguidCatalogDao,
  ) {}

  findByAaguid(aaguid: string): Promise<PasskeyAaguidCatalogEntry | null> {
    return this.dao.findByAaguid(aaguid);
  }

  findByAaguids(aaguids: string[]): Promise<PasskeyAaguidCatalogEntry[]> {
    return this.dao.findByAaguids(aaguids);
  }

  upsertMany(entries: UpsertPasskeyAaguidCatalogEntry[]): Promise<void> {
    return this.dao.upsertMany(entries);
  }

  getSyncState(sourceKey: string): Promise<PasskeyAaguidCatalogSyncState | null> {
    return this.dao.getSyncState(sourceKey);
  }

  saveSyncState(state: UpsertPasskeyAaguidCatalogSyncState): Promise<void> {
    return this.dao.saveSyncState(state);
  }
}