import type { ExternalOperationContext } from '../calendar/CalendarIntegrationService.js';

export const MICROSOFT_CAPABILITIES = [
  'outlook.read',
  'outlook.send',
  'onedrive.read',
  'calendar.read',
  'calendar.write', 'contacts.read', 'contacts.write', 'outlook.drafts', 'outlook.organize', 'onedrive.create', 'onedrive.write',
] as const;
export type MicrosoftCapability = (typeof MICROSOFT_CAPABILITIES)[number];
export type MicrosoftService = 'outlook' | 'onedrive' | 'calendar' | 'contacts';
export type MicrosoftOperation =
  | 'outlook.search'
  | 'outlook.message'
  | 'outlook.conversation'
  | 'outlook.attachment'
  | 'outlook.send'
  | 'onedrive.browse'
  | 'onedrive.search'
  | 'onedrive.metadata'
  | 'onedrive.read'
  | 'onedrive.download';

export interface MicrosoftAccountDto {
  provider: 'microsoft';
  providerAccountId: string;
  providerAccountUsername: string;
  tenantId: string;
  accountKind: 'personal' | 'organization';
  email?: string;
  displayName?: string;
  grantedCapabilities: MicrosoftCapability[];
  enabledCapabilities: MicrosoftCapability[];
  missingCapabilities: MicrosoftCapability[];
  reconnectRequired: boolean;
  status: 'connected' | 'reconnect_required';
  isDefaultFor: MicrosoftService[];
  preferredCalendarId?: string;
}

export interface MicrosoftDownloadDto {
  id: string;
  url: string;
  expiresAt: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface MicrosoftSendPreview {
  providerAccountId: string;
  senderAccount: { providerAccountId: string; email: string };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  replyToMessageId?: string;
  attachments: {
    downloadId: string;
    name: string;
    mimeType: string;
    size: number;
    sha256: string;
  }[];
  digest: string;
}

export interface MicrosoftIntegrationService {
  availableCapabilities(userId: string): Promise<MicrosoftCapability[]>;
  listAccounts(userId: string): Promise<{
    accounts: MicrosoftAccountDto[];
    defaults: Partial<Record<MicrosoftService, string>>;
  }>;
  prepareSend(userId: string, args: Record<string, unknown>): Promise<MicrosoftSendPreview>;
  prepareRead(
    userId: string,
    operation: Exclude<MicrosoftOperation, 'outlook.send'>,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  disconnect(userId: string, providerAccountId: string): Promise<void>;
  disconnectAll(userId: string): Promise<void>;
  setDefault(userId: string, service: MicrosoftService, providerAccountId: string): Promise<void>;
  execute(
    userId: string,
    operation: MicrosoftOperation,
    args: Record<string, unknown>,
    context?: ExternalOperationContext,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
}
