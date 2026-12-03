import type { GoogleCapability, GoogleService } from '../../../../shared/integrations/google/GoogleIntegrationService.js';

export interface GoogleAccountPolicy {
  userId: string;
  providerAccountId: string;
  enabledCapabilities: GoogleCapability[];
  version: number;
  revocationPending?: boolean;
}

export interface GoogleOAuthTransaction {
  txnId: string;
  userId: string;
  status: 'pending' | 'connected' | 'failed';
  expiresAt: number;
  providerAccountId?: string;
  error?: string;
}

export interface GoogleDownloadReference {
  id: string;
  userId: string;
  providerAccountId: string;
  service: GoogleService;
  resource: { fileId?: string; messageId?: string; attachmentId?: string; partId?: string; exportMimeType?: string };
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  expiresAt: number;
}
