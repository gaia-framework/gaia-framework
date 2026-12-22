export const retainedDeskExpiry = '9999-12-31T23:59:59.000Z';

// Revisions and account lock order must agree across workers regardless of host locale.
export function compareDeskIds(left: string, right: string) {
  if (left === right) return 0;

  return left < right ? -1 : 1;
}

export function receiptExpiry(status: DeskItem['status']) {
  return status === 'unknown' ? retainedDeskExpiry : new Date(Date.now() + 7 * 86400000).toISOString();
}

export type DeskKind = 'contact' | 'draft' | 'send' | 'organize' | 'document' | 'folder' | 'rename'
  | 'copy' | 'move' | 'edit' | 'compare' | 'summary';

export interface DeskInput {
  kind: DeskKind;
  provider: 'local' | 'google' | 'microsoft';
  providerAccountId?: string;
  title: string;
  body?: string;
  email?: string;
  alias?: string;
  otherEmails?: string[];
  importantDate?: string;
  relationship?: string;
  phone?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  resourceId?: string;
  version?: string;
  destinationId?: string;
  format?: 'text' | 'markdown' | 'docx' | 'googleDoc';
  action?: 'archive' | 'read' | 'unread' | 'label' | 'unlabel' | 'move';
  ids?: string[];
  attachmentId?: string;
  sourceDocumentId?: string;
  replyBody?: string;
  replySubject?: string;
  recipientSources?: {
    provider: 'local' | 'google' | 'microsoft';
    providerAccountId?: string;
    id: string;
    version: string;
    email: string;
  }[];
}

export interface DeskEntry {
  id: string;
  title: string;
  detail: string;
  followUpEmail?: string;
  mailState?: 'draft' | 'read' | 'unread';
  canReply?: boolean;
  alias?: string;
  otherEmails?: string[];
  importantDate?: string;
  relationship?: string;
  phone?: string;
  email?: string;
  version?: string;
  kind?: string;
}

export interface DeskSearch {
  provider: 'google' | 'microsoft';
  providerAccountId: string;
  source: 'mail' | 'files' | 'contacts' | 'destinations';
  query: string;
}

export interface DeskItem {
  id: string;
  revision: number;
  status: 'pending' | 'dispatching' | 'cancelled' | 'completed' | 'failed' | 'unknown';
  createdAt: string;
  expiresAt: string;
  input: DeskInput;
  details: string[];
  result?: string;
  digest: string;
}

export interface DeskDecision {
  decision: 'approve' | 'cancel';
  reviewVersion: 1;
  revision: number;
  digest: string;
}

export interface DeskDocument {
  bytes: Buffer;
  name: string;
  mimeType: string;
}
