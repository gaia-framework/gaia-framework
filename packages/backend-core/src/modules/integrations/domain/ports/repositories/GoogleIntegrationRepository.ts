import type { GoogleAccountPolicy, GoogleDownloadReference, GoogleOAuthTransaction } from '../../models/GoogleIntegration.js';
import type { GoogleCapability, GoogleService } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';

export interface GoogleSendOutcome {
  digest: string;
  status: string;
  result?: Record<string, unknown>;
}

export interface GoogleIntegrationRepository {
  getAccount(userId: string, accountId: string): Promise<GoogleAccountPolicy | undefined>;
  listAccounts(userId: string): Promise<GoogleAccountPolicy[]>;
  saveAccount(userId: string, accountId: string, capabilities: GoogleCapability[], expectedVersion?: number): Promise<boolean>;
  removeAccount(userId: string, accountId: string): Promise<void>;
  beginDisconnect(userId: string, accountId: string, expectedVersion: number): Promise<boolean>;
  defaults(userId: string): Promise<Partial<Record<GoogleService, string>>>;
  setDefault(userId: string, service: GoogleService, accountId: string, ifAbsent?: boolean): Promise<void>;
  createTransaction(transaction: GoogleOAuthTransaction): Promise<void>;
  getTransaction(userId: string, txnId: string): Promise<GoogleOAuthTransaction | undefined>;
  finishTransaction(userId: string, txnId: string, status: 'connected' | 'failed', accountId?: string, error?: string): Promise<void>;
  createDownload(reference: GoogleDownloadReference): Promise<void>;
  getDownload(userId: string, id: string): Promise<GoogleDownloadReference | undefined>;
  getSend(userId: string, operationKey: string): Promise<GoogleSendOutcome | undefined>;
  claimSend(userId: string, operationKey: string, digest: string): Promise<GoogleSendOutcome & { claimed: boolean }>;
  finishSend(userId: string, operationKey: string, status: 'sent' | 'unknown', result?: Record<string, unknown>): Promise<void>;
}
