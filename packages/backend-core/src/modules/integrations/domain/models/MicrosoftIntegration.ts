import type {
  MicrosoftCapability,
  MicrosoftService,
} from '../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

/** Serialized MSAL state is secret material and must only occupy encrypted typed storage. */
export interface MicrosoftAccount {
  userId: string;
  providerAccountId: string;
  tenantId: string;
  localAccountId: string;
  homeAccountId: string;
  username: string;
  displayName?: string;
  accountKind: 'personal' | 'organization';
  enabledCapabilities: MicrosoftCapability[];
  grantedScopes: string[];
  preferredCalendarId?: string;
  reconnectRequired: boolean;
  version: number;
  cacheVersion: number;
}

export interface MicrosoftCacheLease {
  owner: string;
  cacheVersion: number;
  serializedCache: string;
}

export interface MicrosoftOAuthTransaction {
  txnId: string;
  userId: string;
  status: 'pending' | 'connected' | 'failed';
  expiresAt: number;
  providerAccountId?: string;
  error?: string;
}

export interface MicrosoftDownloadReference {
  id: string;
  userId: string;
  providerAccountId: string;
  service: Exclude<MicrosoftService, 'calendar'>;
  resource: { itemId?: string; driveId?: string; messageId?: string; attachmentId?: string };
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  expiresAt: number;
}
