import { inject, injectable, optional } from 'inversify';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { GoogleIntegrationService } from '../../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftIntegrationService } from '../../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import type { ActionProposal, DeskAssistance, DeskLookup, MailProposal } from '../../../../../../shared/integrations/DeskAssistance.js';
import { deskInput, deskPrepare, deskSearch } from '../../../../../../shared/integrations/DeskSchemas.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { IntegrationTypes } from '../../../../infrastructure/di/types.js';
import type { DeskEntry, DeskItem, DeskSearch } from '../../../../domain/models/Desk.js';
import { DeskService } from '../DeskService.js';
import { buildMailReview } from './MailProposal.js';

const normalize = (value: string) => value.normalize('NFC').trim().toLowerCase();
const limit = 15;

function result(item: DeskItem) {
  const reference = { status: item.status, reviewId: item.id, revision: item.revision };
  if (item.status === 'completed') return { ...reference, untrustedDetails: item.details.join('\n').slice(0, 8000) };

  return reference;
}

function matches(source: DeskLookup['source'], item: DeskItem) {
  if (source === 'reviews') return item.status === 'pending';
  if (source === 'activity') return true;
  if (source === 'drafts' && item.status === 'pending') return ['draft', 'send'].includes(item.input.kind);
  if (item.status !== 'completed') return false;
  if (source === 'drafts') return item.input.kind === 'draft';
  if (source === 'summaries') return item.input.kind === 'summary';

  return source === 'documents' && item.input.kind === 'document' && item.input.provider === 'local';
}

function metadata(item: DeskItem) {
  const { kind, title, provider, providerAccountId } = item.input;

  return { reviewId: item.id, revision: item.revision, status: item.status, createdAt: item.createdAt,
    kind, title, provider, providerAccountId,
    ...(['send', 'draft'].includes(kind) ? { hasAttachment: !!item.input.attachmentId, toCount: item.input.to?.length ?? 0 } : {}),
    ...(item.status === 'completed' && kind === 'document' && provider === 'local' ? { attachmentId: item.id } : {}),
    ...(item.status === 'completed' && kind === 'draft' ? { savedDraftId: item.id } : {}) };
}

function bounded<T>(entries: T[], partial = false) {
  return { entries: entries.slice(0, limit), partial: partial || entries.length > limit };
}

function matchesMailbox(item: DeskItem, { provider, providerAccountId }: Partial<DeskSearch>) {
  return (!provider || provider === item.input.provider)
    && (!providerAccountId || providerAccountId === item.input.providerAccountId);
}

function mailEntry(row: DeskEntry) {
  if (!row.canReply || !row.email || !row.version) return row;

  // Copy the provider's verified reply fields, never infer a recipient from an excerpt.
  return { ...row, reply: { resourceId: row.id, version: row.version, title: row.title, to: [row.email] } };
}

function sentEntries(entries: DeskEntry[], target: Partial<DeskSearch>, query: string) {
  const phrase = normalize(query.replace(/^in:sent\s*/i, ''));

  return entries.filter(row => row.followUpEmail && row.version
    && normalize(row.title + ' ' + row.followUpEmail).includes(phrase))
    .map(row => ({ provider: target.provider, providerAccountId: target.providerAccountId,
      title: row.title, messageId: row.id, version: row.version, expectedEmail: row.followUpEmail }));
}

@injectable()
export class DeskAssistant implements DeskAssistance {
  constructor(
    @inject(IntegrationTypes.DeskService) private readonly desk: DeskService,
    @inject(SharedTypes.GoogleIntegrationService) @optional() private readonly google?: Pick<GoogleIntegrationService, 'listAccounts'>,
    @inject(SharedTypes.MicrosoftIntegrationService) @optional() private readonly microsoft?: Pick<MicrosoftIntegrationService, 'listAccounts'>,
  ) {}

  private async selectAccount<T extends { provider?: string; providerAccountId?: string }>(owner: string, input: T) {
    if (!input.provider || input.provider === 'local' || input.providerAccountId) return input;
    const service = input.provider === 'google' ? this.google : this.microsoft;
    const choices = (await service?.listAccounts(owner))?.accounts;
    if (choices?.length !== 1 || choices[0].status !== 'connected' || choices[0].reconnectRequired)
      throw new AppError(422, 'Choose the connected account.');

    return { ...input, providerAccountId: choices[0].providerAccountId };
  }

  async find(owner: string, lookup: DeskLookup) {
    const { source, reviewId, query = '', ...requested } = lookup;
    if (reviewId) return this.readReview(owner, source, reviewId, requested);
    if (['sent', 'mail', 'files', 'contacts', 'destinations'].includes(source)) {
      const account = await this.selectAccount(owner, requested);
      const sent = source === 'sent';
      const search: DeskSearch = deskSearch.parse(sent ? { ...account, source: 'mail', query: 'in:sent' } : { source, query, ...account });
      const { entries, partial } = await this.desk.search(owner, search);
      if (sent) return bounded(sentEntries(entries, account, query), partial);

      return bounded(source === 'mail' ? entries.map(mailEntry) : entries, partial);
    }
    const text = normalize(query);
    const { items, contacts } = await this.desk.list(owner);
    if (source === 'people') {
      if (!text) throw new AppError(422, 'Provide a name or address.');

      return bounded(contacts.filter(contact => [contact.title, contact.alias, contact.email, ...(contact.otherEmails ?? [])]
        .some(value => value && normalize(value).includes(text))).map(({ id, title, email, otherEmails, version }) =>
        ({ id, title, email, otherEmails, version })));
    }

    // An attachment belongs to the private Desk, even when the intended sender is a connected mailbox.
    const selected = items.filter(item => matches(source, item) && normalize(item.input.title).includes(text)
      && (source === 'documents' || matchesMailbox(item, requested)));
    if (source === 'summaries') return bounded(selected.map(item => ({ ...metadata(item), ids: item.input.ids })));

    return bounded(selected.map(metadata));
  }

  private async readReview(owner: string, source: DeskLookup['source'], id: string, account: Partial<DeskSearch>) {
    const item = await this.desk.get(owner, id);
    if (!matches(source, item) || (source !== 'documents' && !matchesMailbox(item, account)))
      throw new AppError(404, 'Review not found.');
    if (source === 'activity') return metadata(item);
    if (source === 'summaries') return { ...metadata(item), ids: item.input.ids };
    if (source === 'documents') return { ...metadata(item), body: item.input.body, format: item.input.format };
    // Non-mail edits require a complete replacement. Only the exact pending
    // review exposes those fields, never list results or operation receipts.
    if (source === 'reviews' && !['draft', 'send'].includes(item.input.kind))
      return { ...metadata(item), ...deskInput.parse(item.input) };
    const { to, cc, bcc, body, attachmentId, resourceId } = item.input;

    return { ...metadata(item), to, cc, bcc, body, attachmentId, resourceId };
  }

  async mail(owner: string, conversation: string, proposal: MailProposal) {
    const target = proposal.reviewId || proposal.savedDraftId ? proposal : await this.selectAccount(owner, proposal);
    const input = await buildMailReview(this.desk, owner, target);

    return result(await this.desk.proposeReview(owner, conversation, input));
  }

  async action(owner: string, conversation: string, proposal: ActionProposal) {
    const { reviewId: id, ...request } = proposal;
    if (id) {
      const item = await this.desk.get(owner, id);
      if (item.input.kind !== proposal.kind) throw new AppError(409, 'Choose the matching kind of review.');
    }
    const input = deskPrepare.parse(id ? { ...request, id } : await this.selectAccount(owner, request));

    return result(await this.desk.proposeReview(owner, conversation, input));
  }
}
