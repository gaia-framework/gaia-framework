import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { z } from 'zod';
import type { GoogleMailComposer } from '../../../application/ports/providers/GoogleMailComposer.js';
import type { DeskContext } from '../../../application/ports/providers/DeskGateway.js';
import { parseDraftReceipt } from '../../../application/services/desk/DeskDraftReceipt.js';
import { sameMailbox } from '../../../../../shared/integrations/MailAddress.js';
import type { DeskInput } from '../../../domain/models/Desk.js';
import { type DeskHttp, gmail, graph, fingerprint, requireVersion, segment, unsupported } from './DeskHttp.js';
import { previewChange } from './DeskMailChanges.js';
import { googleMessageIdIssue, mailSource, type MailSource } from './DeskMailSources.js';
import { summarizeMail } from './DeskMailSummary.js';

const email = z.email().max(254);
const replySubject = (subject: string) => subject.replace(/^re:\s*/i, '');

function validateEnvelope(input: DeskInput) {
  const recipients = [...(input.to ?? []), ...(input.cc ?? []), ...(input.bcc ?? [])];
  if (recipients.some(value => !email.safeParse(value).success) || /[\p{Cc}\p{Cf}]/u.test(input.title))
    unsupported('Enter a plain subject and valid email addresses.');
  if (recipients.length !== new Set(recipients.map(value => value.toLowerCase())).size)
    unsupported('Remove duplicate recipients, including hidden recipients.');
  if (input.kind === 'send' && (!input.to?.length || !input.body?.trim()))
    unsupported('Add a recipient and a message.');
}

function validateGoogleThread(source: MailSource) {
  segment(source.threadId);
  const issue = googleMessageIdIssue(source.messageId);
  if (issue) unsupported(issue);
}

async function replySource(http: DeskHttp, input: DeskInput) {
  validateEnvelope(input);
  if (!input.resourceId) return undefined;
  const google = input.provider === 'google';
  const source = await mailSource(http, google, input.resourceId);
  requireVersion(input.version, source.entry.version!);
  if (!source.canReply || !input.to || !sameMailbox(input.to[0], source.entry.email))
    unsupported('Check the original sender and Reply-To. Start a new email to use a different address.');
  if (!source.subject || replySubject(input.title) !== replySubject(source.subject))
    unsupported('Keep the original subject to reply in this thread.');
  if (google) validateGoogleThread(source);
  else if (input.to.length !== 1 || input.cc?.length || input.bcc?.length)
    unsupported('For a threaded Outlook reply, use the original sender only.');
  else if (input.attachmentId) {
    const issue = googleMessageIdIssue(source.messageId);
    if (issue) unsupported(issue);
  }

  return source;
}

export async function previewMail(http: DeskHttp, input: DeskInput): Promise<string[]> {
  if (input.kind === 'summary') return summarizeMail(http, input.provider === 'google', input.ids ?? []);
  if (input.kind === 'organize') return previewChange(http, input);
  const source = await replySource(http, input);
  const result = [input.kind === 'send'
    ? 'Send this email now. Any earlier draft stays in the mailbox.'
    : 'Create a new draft in this mailbox. No email will be sent.'];

  if (source) result.push('Reply to: ' + source.entry.title + ' · ' + source.entry.detail);
  if (input.bcc?.length) result.push('Hidden recipients: ' + input.bcc.join(', '));
  if (source && (input.to!.length > 1 || input.cc?.length || input.bcc?.length))
    result.push('Additional recipients will receive this reply.');

  return result;
}

async function composeMessage(
  context: DeskContext, composer: GoogleMailComposer, operationKey: string, source?: MailSource,
) {
  const { input, sender, document } = context;
  if (!email.safeParse(sender).success) unsupported('Check the connected sender address.');
  const bytes = await composer.compose({
    providerAccountId: input.providerAccountId!,
    senderAccount: { providerAccountId: input.providerAccountId!, email: sender },
    to: input.to ?? [], cc: input.cc ?? [], bcc: input.bcc ?? [], subject: input.title, body: input.body ?? '',
    inReplyTo: source?.messageId, attachments: [], digest: fingerprint(input),
  }, document ? [document] : [], operationKey);
  if (input.provider === 'microsoft') {
    const endpoint = '/messages/' + segment(input.resourceId) + (input.kind === 'send' ? '/reply' : '/createReply');

    return { url: graph + endpoint, body: Buffer.from(bytes.toString('base64'), 'ascii') };
  }
  const message = { raw: bytes.toString('base64url'), threadId: source?.threadId };

  return input.kind === 'send'
    ? { url: gmail + '/messages/send', body: message }
    : { url: gmail + '/drafts', body: { message } };
}

function outlookRequest({ input, document }: DeskContext) {
  const send = input.kind === 'send';
  const recipients = (list?: string[]) => (list ?? []).map(address => ({ emailAddress: { address } }));
  const message = {
    subject: input.title,
    body: { contentType: 'Text', content: input.body ?? '' },
    toRecipients: recipients(input.to),
    ccRecipients: recipients(input.cc),
    bccRecipients: recipients(input.bcc),
    attachments: document ? [{
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: document.name, contentType: document.mimeType, contentBytes: document.bytes.toString('base64'),
    }] : [],
  };
  const endpoint = input.resourceId
    ? '/messages/' + segment(input.resourceId) + (send ? '/reply' : '/createReply')
    : send ? '/sendMail' : '/messages';

  return { url: graph + endpoint, body: send || input.resourceId ? { message } : message };
}

export async function applyMail(
  http: DeskHttp, context: DeskContext, composer: GoogleMailComposer, operationKey: string, authorize: () => Promise<void>,
) {
  const { input } = context;
  const source = await replySource(http, input);
  // Graph accepts attachments in a threaded reply as a single base64 MIME request.
  const request = input.provider === 'google' || (source && context.document)
    ? await composeMessage(context, composer, operationKey, source) : outlookRequest(context);
  await authorize();
  const result = await http.json<{ id?: string; changeKey?: string; message?: { id?: string } }>(
    request.url, 'POST', request.body, Buffer.isBuffer(request.body) ? { 'Content-Type': 'text/plain' } : {},
  );
  if (input.kind === 'send') return 'Accepted by the mail provider';
  if (!result.id) unsupported('The mailbox did not return a draft ID. Check the mailbox before retrying.');
  segment(result.id);
  if (!(input.provider === 'google' ? result.message?.id : result.changeKey))
    return 'Draft saved to mailbox · ID: ' + result.id + ' · No revision available';
  const version = fingerprint([result.id, result.message?.id, result.changeKey, input]);

  return 'Draft saved to mailbox · ID: ' + result.id + ' · Revision: ' + version;
}

export async function checkDraft(http: DeskHttp, input: DeskInput, receipt: string) {
  const parsed = parseDraftReceipt(receipt);
  if (!parsed?.revision) return 'unavailable' as const;
  const { id, revision } = parsed;
  // Older receipts hashed missing version fields. They cannot prove that the draft changed.
  if (revision === fingerprint([id, undefined, undefined, input])) return 'unavailable' as const;
  const google = input.provider === 'google';
  const url = google
    ? gmail + '/drafts/' + segment(id) + '?format=minimal&fields=id,message(id)'
    : graph + '/messages/' + segment(id) + '?$select=id,changeKey,isDraft';
  try {
    const record = await http.json<{ id: string; message?: { id: string }; changeKey?: string; isDraft?: boolean }>(url);
    if (record.id !== id || (google ? !record.message?.id : !record.isDraft || !record.changeKey))
      return 'unavailable' as const;
    const current = fingerprint([id, record.message?.id, record.changeKey, input]);

    return current === revision ? 'unchanged' as const : 'changed' as const;
  } catch (error) {
    if (error instanceof ExternalProviderRejection && error.statusCode === 404) return 'unavailable' as const;
    throw error;
  }
}
