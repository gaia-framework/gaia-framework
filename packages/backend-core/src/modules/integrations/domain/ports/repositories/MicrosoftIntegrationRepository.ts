import type {
  MicrosoftAccount,
  MicrosoftCacheLease,
  MicrosoftDownloadReference,
  MicrosoftOAuthTransaction,
} from '../../models/MicrosoftIntegration.js';
import type {
  MicrosoftCapability,
  MicrosoftService,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

export interface MicrosoftIntegrationRepository {
  getAccount(userId: string, accountId: string): Promise<MicrosoftAccount | undefined>;
  listAccounts(userId: string): Promise<MicrosoftAccount[]>;
  saveAuthorizedAccount(
    account: Omit<MicrosoftAccount, 'version' | 'cacheVersion'>,
    serializedCache: string,
    expectedVersion?: number,
  ): Promise<boolean>;
  setPolicy(
    userId: string,
    accountId: string,
    capabilities: MicrosoftCapability[],
    expectedVersion: number,
  ): Promise<boolean>;
  setPreferredCalendar(
    userId: string,
    accountId: string,
    calendarId: string,
    expectedVersion: number,
  ): Promise<boolean>;
  removeAccount(userId: string, accountId: string): Promise<void>;
  defaults(userId: string): Promise<Partial<Record<MicrosoftService, string>>>;
  setDefault(
    userId: string,
    service: MicrosoftService,
    accountId: string,
    ifAbsent?: boolean,
  ): Promise<void>;
  acquireCacheLease(
    userId: string,
    accountId: string,
    owner: string,
    expiresAt: number,
  ): Promise<MicrosoftCacheLease | undefined>;
  renewCacheLease(
    userId: string,
    accountId: string,
    owner: string,
    expiresAt: number,
  ): Promise<boolean>;
  persistCache(
    userId: string,
    accountId: string,
    lease: MicrosoftCacheLease,
    serializedCache: string,
    scopes: string[],
  ): Promise<boolean>;
  releaseCacheLease(userId: string, accountId: string, owner: string): Promise<void>;
  markReconnect(userId: string, accountId: string, owner: string): Promise<void>;
  createTransaction(transaction: MicrosoftOAuthTransaction): Promise<void>;
  getTransaction(userId: string, txnId: string): Promise<MicrosoftOAuthTransaction | undefined>;
  finishTransaction(
    userId: string,
    txnId: string,
    status: 'connected' | 'failed',
    accountId?: string,
    error?: string,
  ): Promise<void>;
  createDownload(reference: MicrosoftDownloadReference): Promise<void>;
  getDownload(userId: string, id: string): Promise<MicrosoftDownloadReference | undefined>;
}
