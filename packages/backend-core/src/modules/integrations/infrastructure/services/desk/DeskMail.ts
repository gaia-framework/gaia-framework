import { z } from 'zod';
import type { GoogleMailComposer } from '../../../application/ports/providers/GoogleMailComposer.js';
import type { DeskContext } from '../../../application/ports/providers/DeskGateway.js';
import type { DeskInput } from '../../../domain/models/Desk.js';
import { type DeskHttp, gmail, graph, fingerprint, requireVersion, segment, unsupported } from './DeskHttp.js';
import { previewChange } from './DeskMailChanges.js';
import { mailSource, type MailSource } from './DeskMailSources.js';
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
  if (!source.messageId || source.messageId.length > 512 || !/^<[!-~]+>$/u.test(source.messageId))
    unsupported('The original message has no valid threading information. Start a new email.');
  const parts = source.messageId.slice(1, -1).split('@');
  if (parts.length !== 2 || parts.some(part => !part || /[<>,;:"]/u.test(part)))
    unsupported('Invalid source message ID.');
}

async function replySource(http: DeskHttp, input: DeskInput) {
  validateEnvelope(input);
  if (!input.resourceId) return undefined;
  const google = input.provider === 'google';
  const source = await mailSource(http, google, input.resourceId);
  requireVersion(input.version, source.entry.version!);
  if (!source.canReply || !source.entry.email || input.to?.[0] !== source.entry.email)
    unsupported('Check the original sender and Reply-To. Start a new email to use a different address.');
  if (!source.subject || replySubject(input.title) !== replySubject(source.subject))
    unsupported('Keep the original subject to reply in this thread.');
  if (google) validateGoogleThread(source);
  else if (input.to.length !== 1 || input.cc?.length || input.bcc?.length || input.attachmentId)
    unsupported('For a threaded Outlook reply, use the original sender only and no attachments.');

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

async function gmailRequest(
  context: DeskContext, composer: GoogleMailComposer, operationKey: string, source?: MailSource,
) {
  const { input, sender, document } = context;
  if (!email.safeParse(sender).success) unsupported('Check the connected Gmail address.');
  const bytes = await composer.compose({
    providerAccountId: input.providerAccountId!,
    senderAccount: { providerAccountId: input.providerAccountId!, email: sender },
    to: input.to ?? [], cc: input.cc ?? [], bcc: input.bcc ?? [], subject: input.title, body: input.body ?? '',
    inReplyTo: source?.messageId, attachments: [], digest: fingerprint(input),
  }, document ? [document] : [], operationKey);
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
  const request = input.provider === 'google'
    ? await gmailRequest(context, composer, operationKey, source) : outlookRequest(context);
  await authorize();
  const result = await http.json<{ id?: string; changeKey?: string; message?: { id?: string } }>(
    request.url, 'POST', request.body,
  );
  if (input.kind === 'send') return 'Accepted by the mail provider';
  if (!result.id) unsupported('The mailbox did not return a draft ID. Check the mailbox before retrying.');
  segment(result.id);
  const version = fingerprint([result.id, result.message?.id, result.changeKey, input]);

  return 'Draft saved to mailbox · ID: ' + result.id + ' · Revision: ' + version;
}
