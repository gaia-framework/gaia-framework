import { z } from 'zod';
import { sameMailbox } from '../../../../../shared/integrations/MailAddress.js';
import type { FollowRecord } from '../../../domain/MailFollowUp.js';
import { changed, type DeskHttp, gmail, graph, segment } from '../../../../integrations/infrastructure/services/desk/DeskHttp.js';

interface Header { name: string; value: string }
interface Event {
  id: string;
  sent: boolean;
  draft: boolean;
  from?: string;
  received: number;
  headers: Header[];
}

interface Gmail {
  id: string;
  labelIds?: string[];
  threadId: string;
  internalDate: string;
  payload?: { headers?: Header[] };
}

interface Outlook {
  id: string;
  conversationId: string;
  parentFolderId: string;
  isDraft: boolean;
  receivedDateTime: string;
  from?: { emailAddress?: { address?: string } };
  sender?: { emailAddress?: { address?: string } };
  internetMessageHeaders?: Header[];
}

function single(headers: Header[], key: string) {
  const values = headers.filter(header => header.name.toLowerCase() === key);

  return values.length === 1 ? values[0].value : undefined;
}

function googleEvent(row: Gmail, thread: string): Event {
  if (row.threadId !== thread || !row.id) changed();
  const headers = row.payload?.headers ?? [];
  const raw = single(headers, 'from') ?? '';
  const bracketed = /^[^<>,;@]*<([^<>]+)>$/u.exec(raw);
  const from = z.email().safeParse(bracketed?.[1] ?? raw).data;
  const labels = row.labelIds ?? [];

  return {
    id: row.id, from, headers, received: Number(row.internalDate),
    sent: labels.includes('SENT'), draft: labels.includes('DRAFT'),
  };
}

async function gmailThread(http: DeskHttp, thread: string) {
  const query = new URLSearchParams({ format: 'metadata' });
  for (const name of ['From', 'In-Reply-To', 'Subject', 'Auto-Submitted', 'Precedence', 'Return-Path', 'X-Autoreply'])
    query.append('metadataHeaders', name);
  const data = await http.json<{ id: string; messages: Gmail[] }>(
    gmail + '/threads/' + segment(thread) + '?' + query.toString(),
  );
  if (data.id !== thread || data.messages.length > 50) changed();

  return data.messages.map(row => googleEvent(row, thread));
}

async function outlookThread(http: DeskHttp, thread: string) {
  if (!/^[\w=+/-]{1,512}$/u.test(thread)) changed();
  const query = new URLSearchParams({
    $filter: "conversationId eq '" + thread + "'",
    $select: 'id,conversationId,parentFolderId,from,sender,isDraft,receivedDateTime,internetMessageHeaders',
    $top: '50',
  });
  const [folder, page] = await Promise.all([
    http.json<{ id: string }>(graph + '/mailFolders/sentitems?$select=id'),
    http.json<{ value: Outlook[]; '@odata.nextLink'?: string }>(graph + '/messages?' + query.toString()),
  ]);
  if (!folder.id || page['@odata.nextLink'] || page.value.length > 50) changed();

  return page.value.map(row => {
    if (row.conversationId !== thread || !row.id || !row.parentFolderId || typeof row.isDraft !== 'boolean') changed();
    const from = row.from?.emailAddress?.address;

    return {
      id: row.id, headers: row.internetMessageHeaders ?? [], received: Date.parse(row.receivedDateTime),
      sent: row.parentFolderId === folder.id, draft: row.isDraft,
      from: sameMailbox(from, row.sender?.emailAddress?.address) ? from : undefined,
    };
  });
}

function automatic(headers: Header[]) {
  if (headers.some(h => h.name.toLowerCase() === 'auto-submitted' && h.value.toLowerCase() !== 'no')) return true;
  if (headers.some(h => ['precedence', 'x-autoreply'].includes(h.name.toLowerCase()))) return true;
  if (single(headers, 'return-path')?.trim() === '<>') return true;
  const subject = single(headers, 'subject') ?? '';

  return /^(?:fwd?|delivery status|undeliverable|automatic reply|out of office|auto[- ]?reply)\b/i.test(subject);
}

type Thread = Pick<FollowRecord, 'provider' | 'thread' | 'messageId' | 'expectedEmail' | 'anchor'>;

export async function inspectFollowedThread(http: DeskHttp, selected: Thread): Promise<'unchanged' | 'reply' | 'check'> {
  const rows: Event[] = selected.provider === 'google'
    ? await gmailThread(http, selected.thread)
    : await outlookThread(http, selected.thread);
  const original = rows.find(row => row.id === selected.messageId);
  if (!original?.sent || original.draft || rows.some(row => !Number.isFinite(row.received))
    || new Set(rows.map(row => row.id)).size !== rows.length) return 'check';
  const changes = rows.filter(row => row.id !== original.id && row.received >= original.received);
  if (!changes.length) return 'unchanged';

  for (const row of changes) {
    if (row.draft || row.sent || row.received === original.received || automatic(row.headers)) continue;
    if (!sameMailbox(row.from, selected.expectedEmail)) continue;
    if (single(row.headers, 'in-reply-to')?.trim() === selected.anchor) return 'reply';
  }

  return 'check';
}
