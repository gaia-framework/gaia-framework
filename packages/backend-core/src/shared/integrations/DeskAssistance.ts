import { z } from 'zod';
import { deskId, deskInput, deskPrepare, deskSearch } from './DeskSchemas.js';

const input = deskInput.shape;
const revision = z.number().int().positive();
const account = deskSearch.pick({ provider: true, providerAccountId: true }).partial();

export const deskLookup = account.extend({
  source: z.enum(['reviews', 'drafts', 'documents', 'people', 'activity', 'summaries', 'sent', 'mail', 'contacts', 'files', 'destinations'])
    .describe('reviews = pending. drafts = pending emails and saved drafts. documents = saved private documents. summaries = exact selection of a prior email summary for a follow-up request. people = GAIA saved contacts and nicknames, supply query. contacts = connected address book only. sent = sent mail eligible for reply tracking. mail = connected mailbox.'),
  query: deskSearch.shape.query.optional(),
  reviewId: deskId.optional(),
});

export const mailProposal = deskInput.pick({
  provider: true, providerAccountId: true, to: true, cc: true, bcc: true, body: true, title: true,
  attachmentId: true, recipientSources: true, resourceId: true, version: true,
}).partial().extend({
  recipientSources: input.recipientSources.describe('Use exact connected address book selections only. For private contacts prefer recipientNames. Omit to keep existing links.'),
  to: input.to.describe('For new sends only or when changing recipients. For a threaded reply copy to from the reply fields returned by mail lookup. For named contacts use recipientNames instead.'),
  kind: z.enum(['draft', 'send']).optional().describe('send prepares an exact send review, including converting a pending draft. draft prepares a private or connected draft review. Neither dispatches mail.'),
  attachmentTitle: input.title.optional().describe('Exact saved private document title instead of attachmentId. Never put a title in an ID field.'),
  reviewId: deskId.optional().describe('Existing pending email ID from find_desk_items source reviews. Always include revision when editing.'),
  revision: revision.optional().describe('Exact pending revision, a positive number.'),
  savedDraftId: deskId.optional(),
  recipientMode: z.enum(['add', 'replace']).optional().describe('Default add preserves all current recipients. For replace supply the complete new list for each changed field. Names and selected contacts count as To unless already in Cc or Bcc. Use [] to clear. Omitted fields are kept.'),
  recipientNames: z.array(input.title).min(1).max(25).optional().describe('Exact personal names or nicknames to add to To. Do not also supply their addresses.'),
  removeAttachment: z.boolean().optional(),
}).strict();

export const actionProposal = deskPrepare.omit({ id: true }).extend({
  reviewId: deskId.optional(),
  ids: input.ids.describe('Required for summary and organize. Use exact message id values returned by source mail. For compare use two document ids.'),
  body: input.body.describe('Document text for document or edit only. Omit for summary and organize.'),
  kind: z.enum(['contact', 'document', 'folder', 'copy', 'move', 'rename', 'edit', 'organize', 'summary', 'compare']),
}).strict();

export type MailProposal = z.infer<typeof mailProposal>;
export type DeskLookup = z.infer<typeof deskLookup>;
export type ActionProposal = z.infer<typeof actionProposal>;

export interface DeskAssistance {
  find(owner: string, input: DeskLookup): Promise<unknown>;
  mail(owner: string, conversation: string, input: MailProposal): Promise<unknown>;
  action(owner: string, conversation: string, input: ActionProposal): Promise<unknown>;
}
