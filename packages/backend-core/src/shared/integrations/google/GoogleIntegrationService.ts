export const GOOGLE_CAPABILITIES = ['gmail.read', 'gmail.send', 'drive.read', 'calendar.read', 'calendar.write', 'contacts.read', 'contacts.write', 'gmail.drafts', 'gmail.organize', 'drive.create', 'drive.write'] as const;
export type GoogleCapability = typeof GOOGLE_CAPABILITIES[number];
export type GoogleService = 'gmail' | 'drive' | 'calendar' | 'contacts';
export type GoogleOperation = 'gmail.search' | 'gmail.message' | 'gmail.thread' | 'gmail.attachment' | 'gmail.send'
  | 'drive.search' | 'drive.metadata' | 'drive.read' | 'drive.download';

export interface GoogleAccountDto {
  provider: 'google';
  providerAccountId: string;
  providerAccountUsername: string;
  email?: string;
  displayName?: string;
  grantedCapabilities: GoogleCapability[];
  enabledCapabilities: GoogleCapability[];
  missingCapabilities: GoogleCapability[];
  reconnectRequired: boolean;
  revocationPending?: boolean;
  status: 'connected' | 'reconnect_required';
  isDefaultFor: GoogleService[];
  preferredCalendarId?: string;
}

export interface GoogleDownloadDto {
  id: string;
  url: string;
  expiresAt: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface GoogleSendPreview {
  providerAccountId: string;
  senderAccount: { providerAccountId: string; email: string };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  attachments: { downloadId: string; name: string; mimeType: string; size: number; sha256: string }[];
  digest: string;
}

export interface GoogleIntegrationService {
  availableCapabilities(userId: string): Promise<GoogleCapability[]>;
  listAccounts(userId: string): Promise<{ accounts: GoogleAccountDto[]; defaults: Partial<Record<GoogleService, string>> }>;
  prepareSend(userId: string, args: Record<string, unknown>): Promise<GoogleSendPreview>;
  prepareRead(userId: string, operation: Exclude<GoogleOperation, 'gmail.send'>, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  disconnect(userId: string, providerAccountId: string): Promise<void>;
  disconnectAll(userId: string): Promise<void>;
  setDefault(userId: string, service: GoogleService, providerAccountId: string): Promise<void>;
  execute(userId: string, operation: GoogleOperation, args: Record<string, unknown>, context?: GoogleOperationContext): Promise<Record<string, unknown>>;
}

/** Supplied by trusted invocation orchestration, never by model arguments. */
export interface GoogleOperationContext {
  operationKey: string;
  approvedDigest?: string;
  abortSignal?: AbortSignal;
  /** Revalidates durable approval and current Run authority immediately before dispatch. */
  authorizeDispatch?: () => Promise<void>;
}
