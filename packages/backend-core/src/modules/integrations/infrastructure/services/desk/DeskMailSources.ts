import { z } from 'zod';
import { sameMailbox } from '../../../../../shared/integrations/MailAddress.js';
import { compareDeskIds, type DeskEntry } from '../../../domain/models/Desk.js';
import { changed, type DeskHttp, fingerprint, gmail, graph, segment } from './DeskHttp.js';

interface GoogleMessage {
  id: string;
  threadId: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: { headers: { name: string; value: string }[] };
}

interface Recipient {
  emailAddress?: { address?: string };
}

interface MicrosoftMessage {
  id: string;
  changeKey: string;
  '@odata.etag'?: string;
  subject: string;
  isRead: boolean;
  isDraft: boolean;
  receivedDateTime?: string;
  bodyPreview: string;
  from?: Recipient;
  replyTo?: Recipient[];
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  bccRecipients?: Recipient[];
  conversationId?: string;
  internetMessageId?: string;
  parentFolderId?: string;
}

export interface MailSource {
  entry: DeskEntry;
  subject: string;
  excerpt: string;
  unread: boolean;
  draft: boolean;
  canReply: boolean;
  messageId?: string;
  threadId?: string;
  etag?: string;
  labels?: string[];
  folder?: string;
}

export const mailLimit = 10;
const projection = '$select=id,changeKey,subject,bodyPreview,from,replyTo,receivedDateTime,isRead,isDraft,parentFolderId'
  + ',toRecipients,ccRecipients,bccRecipients,conversationId,internetMessageId';
// Never request MIME bodies, remote content, attachment bytes or nested MIME parts.
const googleFields = 'fields=id,threadId,internalDate,labelIds,snippet,payload(headers)';
const email = z.email().max(254);

export function safeLine(value: string | undefined, limit: number) {
  if (!value) return '';
  const clean = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

  return clean.length > limit ? clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : clean;
}

function address(value?: string) {
  return email.safeParse(value).data;
}

// Only prefill one plain address or one unambiguous display-name mailbox.
function mailbox(value: string) {
  if (value.length > 512 || /[\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  const bracketed = /^[^<>@,;]*<([^<>]+)>$/.exec(value.trim());

  return address(bracketed?.[1] ?? value.trim());
}

function received(value: number) {
  const date = new Date(value);

  return Number.isFinite(date.valueOf()) ? date.toISOString() : '';
}

export function googleMessageIdIssue(id?: string) {
  if (!id || id.length > 512 || !/^<[!-~]+>$/u.test(id))
    return 'The original message has no valid threading information. Start a new email.';
  const parts = id.slice(1, -1).split('@');
  if (parts.length !== 2 || parts.some(part => !part || /[<>,;:"]/u.test(part)))
    return 'Invalid source message ID.';

  return undefined;
}

// Only advertise a watch when the message has a usable reply anchor.
// Binding still verifies mailbox ownership and checks for newer activity.
export function followUpTarget({ entry, threadId, messageId }: MailSource) {
  const { email: sender, followUpEmail } = entry;
  if (!sender || !followUpEmail || sender.toLowerCase() === followUpEmail.toLowerCase()) return;
  if (!threadId || !messageId || !/^<[^<>\s@]+@[^<>\s@]+>$/u.test(messageId)) return;

  return { email: followUpEmail, thread: threadId, anchor: messageId };
}

function searchEntry(source: MailSource, google: boolean): DeskEntry {
  const thread = !google || (!!source.threadId && !googleMessageIdIssue(source.messageId));

  return {
    ...source.entry,
    followUpEmail: followUpTarget(source)?.email,
    mailState: source.draft ? 'draft' : source.unread ? 'unread' : 'read',
    canReply: source.canReply && thread && !!source.subject && source.subject === source.entry.title,
  };
}

function describe(
  sender: string, alternate: string, timestamp: number, unread: boolean, draft: boolean, excerpt: string,
) {
  const state = draft ? 'Draft' : unread ? 'Unread' : 'Read';

  return [
    state, received(timestamp), 'From: ' + (sender || 'Unknown sender'),
    alternate && 'Check Reply-To: ' + alternate, excerpt && 'Excerpt: “' + excerpt + '”',
  ].filter(Boolean).join(' · ');
}

function fromGoogle(message: GoogleMessage): MailSource {
  segment(message.id);
  const headers = message.payload?.headers ?? [];
  const values = (key: string) => headers.filter(h => h.name.toLowerCase() === key).map(h => h.value);
  const from = values('from');
  const reply = values('reply-to');
  const subject = values('subject');
  const ids = values('message-id');
  const sender = from.length === 1 ? mailbox(from[0]) : undefined;
  const alternate = reply.length !== 0 && (reply.length !== 1 || !sameMailbox(mailbox(reply[0]), sender));
  const labels = [...(message.labelIds ?? [])].sort(compareDeskIds);
  const unread = labels.includes('UNREAD');
  const draft = labels.includes('DRAFT');
  const excerpt = safeLine(message.snippet, 300);
  const detail = describe(
    sender ?? safeLine(from.join(', '), 254),
    alternate ? safeLine(reply.join(', '), 254) || 'Ambiguous address' : '',
    Number(message.internalDate), unread, draft, excerpt,
  );
  const to = values('to');
  const followUpEmail = labels.includes('SENT') && !draft && to.length === 1
    && !values('cc').length && !values('bcc').length ? mailbox(to[0]) : undefined;
  const version = fingerprint([message.id, message.threadId, message.internalDate, labels, from, reply, subject, ids, excerpt, followUpEmail]);

  return {
    entry: {
      id: message.id, title: safeLine(subject[0], 200) || '(No subject)', email: sender, followUpEmail, detail, version, kind: 'mail',
    },
    unread, draft, excerpt, subject: subject[0] ?? '',
    canReply: !!sender && !alternate && !draft && subject.length === 1,
    messageId: ids.length === 1 ? ids[0] : undefined,
    threadId: message.threadId, labels,
  };
}

function fromOutlook(message: MicrosoftMessage, sent = false): MailSource {
  segment(message.id);
  if (!message.changeKey || typeof message.isRead !== 'boolean' || typeof message.isDraft !== 'boolean') changed();
  const original = message.from?.emailAddress?.address;
  const followUpEmail = sent && !message.isDraft && message.toRecipients?.length === 1
    && message.ccRecipients?.length === 0 && message.bccRecipients?.length === 0
    ? address(message.toRecipients[0].emailAddress?.address) : undefined;
  const sender = address(original);
  const replies = message.replyTo ?? [];
  const alternate = replies.length !== 0 && (replies.length !== 1 || !sameMailbox(address(replies[0].emailAddress?.address), sender));
  const excerpt = safeLine(message.bodyPreview, 300);
  const detail = describe(
    sender ?? safeLine(original, 254),
    alternate ? safeLine(replies[0]?.emailAddress?.address, 254) || 'Ambiguous address' : '',
    Date.parse(message.receivedDateTime ?? ''), !message.isRead, message.isDraft, excerpt,
  );

  return {
    entry: {
      id: message.id, title: safeLine(message.subject, 200) || '(No subject)', email: sender,
      followUpEmail, detail, version: message.changeKey, kind: 'mail',
    },
    unread: !message.isRead, draft: message.isDraft, excerpt, subject: message.subject,
    threadId: message.conversationId, messageId: message.internetMessageId,
    canReply: !!sender && !alternate && !message.isDraft, etag: message['@odata.etag'], folder: message.parentFolderId,
  };
}

export async function mailSource(http: DeskHttp, google: boolean, id: string, sent = false) {
  const path = '/messages/' + segment(id) + '?';
  const source = google
    ? fromGoogle(await http.json<GoogleMessage>(gmail + path + googleFields))
    : fromOutlook(await http.json<MicrosoftMessage>(graph + path + projection), sent);
  if (source.entry.id !== id) changed();

  return source;
}

async function googlePage(http: DeskHttp, query: string) {
  const page = await http.json<{ messages?: { id: string }[]; nextPageToken?: string }>(
    gmail + '/messages?maxResults=' + mailLimit + '&q=' + encodeURIComponent(query),
  );
  const rows = page.messages ?? [];
  const sources = await Promise.all(rows.slice(0, mailLimit).map(row => mailSource(http, true, row.id)));

  return { sources, partial: rows.length > mailLimit || !!page.nextPageToken };
}

function outlookSearchFilter(search: string) {
  if (search === 'is:unread') return '&$filter=isRead%20eq%20false';
  if (search) return '&$search=' + encodeURIComponent(JSON.stringify(search));
  return '';
}

async function outlookPage(http: DeskHttp, query: string) {
  const sent = /^in:sent(?:\s|$)/i.test(query);
  const path = sent ? '/mailFolders/sentitems/messages' : '/messages';
  const search = sent ? query.slice('in:sent'.length).trimStart() : query;
  const filter = outlookSearchFilter(search);
  const page = await http.json<{ value: MicrosoftMessage[]; '@odata.nextLink'?: string }>(
    graph + path + '?$top=' + mailLimit + '&' + projection + filter,
  );

  return {
    sources: page.value.slice(0, mailLimit).map(row => fromOutlook(row, sent)),
    partial: page.value.length > mailLimit || !!page['@odata.nextLink'],
  };
}

export async function findMail(http: DeskHttp, google: boolean, query: string) {
  const { sources, partial } = await (google ? googlePage(http, query) : outlookPage(http, query));
  const matches = query === 'is:unread' ? sources.filter(source => source.unread) : sources;

  return { entries: matches.map(source => searchEntry(source, google)), partial: partial || matches.length !== sources.length };
}
