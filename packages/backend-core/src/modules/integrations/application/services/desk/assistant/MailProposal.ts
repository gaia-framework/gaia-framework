import { AppError } from '../../../../../../shared/types/errorTypes.js';
import type { MailProposal } from '../../../../../../shared/integrations/DeskAssistance.js';
import { deskPrepare } from '../../../../../../shared/integrations/DeskSchemas.js';
import { addressKey } from '../../../../../../shared/integrations/MailAddress.js';
import type { DeskInput } from '../../../../domain/models/Desk.js';
import type { DeskService } from '../DeskService.js';

function invalid(message: string): never {
  throw new AppError(422, message);
}

async function original(service: DeskService, owner: string, proposal: MailProposal) {
  const { reviewId, revision, savedDraftId } = proposal;
  if (!!reviewId !== !!revision || (reviewId && savedDraftId)) invalid('Choose one review and its current revision.');
  const id = reviewId ?? savedDraftId;
  if (!id) return undefined;
  const item = await service.get(owner, id);
  if (reviewId) {
    if (item.status !== 'pending' || item.revision !== revision || !['send', 'draft'].includes(item.input.kind))
      throw new AppError(409, 'Refresh the current review.');
  } else if (item.status !== 'completed' || item.input.kind !== 'draft') invalid('Choose a saved draft.');

  return item.input;
}

function mailbox(previous: DeskInput | undefined, proposal: MailProposal) {
  const provider = proposal.provider ?? previous?.provider ?? 'local';
  const same = previous?.provider === provider;
  const providerAccountId = proposal.providerAccountId ?? (same ? previous?.providerAccountId : undefined);
  if (provider === 'local' ? !!providerAccountId : !providerAccountId) invalid('Select a mailbox.');
  if (previous?.resourceId && (!same || previous.providerAccountId !== providerAccountId
    || (proposal.resourceId && proposal.resourceId !== previous.resourceId)
    || (proposal.version && proposal.version !== previous.version))) {
    invalid('Replies must keep the reviewed source and mailbox.');
  }
  if (previous && previous.provider !== 'local' && (!same || previous.providerAccountId !== providerAccountId)
    && previous.recipientSources?.some(source => source.provider !== 'local')) {
    invalid('Re-select connected contacts in the new mailbox.');
  }

  return { provider, providerAccountId };
}

type Source = NonNullable<DeskInput['recipientSources']>[number];

function addresses(current: string[] | undefined, supplied: string[] | undefined, replace: boolean) {
  if (!supplied) return current;
  if (replace || !current?.length) return supplied;
  const result = new Map(current.map(email => [addressKey(email), email]));
  for (const email of supplied) {
    if (!result.has(addressKey(email))) result.set(addressKey(email), email);
  }

  return [...result.values()];
}

function contactSources(previous: DeskInput | undefined, selected: Source[]) {
  const sources = new Map(previous?.recipientSources?.map(source => [addressKey(source.email), source]));
  const refreshed = new Set<string>();
  for (const source of selected) {
    const key = addressKey(source.email);
    const earlier = sources.get(key);
    // A selection may refresh a stale version of the same contact. Two
    // different versions in the same request are still ambiguous.
    if (earlier && (source.id !== earlier.id || source.provider !== earlier.provider
      || source.providerAccountId !== earlier.providerAccountId || (refreshed.has(key) && source.version !== earlier.version)))
      invalid('Select a single current contact for this address.');
    sources.set(key, source);
    refreshed.add(key);
  }

  return sources;
}

function recipients(previous: DeskInput | undefined, proposal: MailProposal, resolved: Source[]) {
  const selected = [...(proposal.recipientSources ?? []), ...resolved];
  const sources = contactSources(previous, selected);
  const replace = proposal.recipientMode === 'replace';
  const verified = (emails?: string[]) => emails?.map(email => sources.get(addressKey(email))?.email ?? email);
  const cc = verified(addresses(previous?.cc, proposal.cc, replace));
  const bcc = verified(addresses(previous?.bcc, proposal.bcc, replace));
  // Only a selection outside Cc/Bcc supplies an implicit To list. Refreshing
  // a hidden contact must neither disclose it nor replace unrelated recipients.
  const copies = new Set([...(cc ?? []), ...(bcc ?? [])]);
  const direct = selected.filter(source => !copies.has(source.email));
  const supplied = proposal.to ?? (direct.length ? [] : undefined);
  const to = verified(addresses(previous?.to, supplied, replace)) ?? [];
  for (const source of direct) {
    if (!to.includes(source.email)) to.push(source.email);
  }
  const included = new Set([...to, ...copies]);
  const linked = [...sources.values()].filter(source => included.has(source.email));

  return {
    to,
    cc,
    bcc,
    recipientSources: linked.length ? linked : undefined,
  };
}

async function resolveAttachment(service: DeskService, owner: string, proposal: MailProposal, previous?: DeskInput) {
  const { attachmentId, attachmentTitle, removeAttachment } = proposal;
  if (removeAttachment) {
    if (attachmentId || attachmentTitle) invalid('Choose whether to attach or remove a file.');

    return undefined;
  }
  if (!attachmentTitle) return attachmentId ?? previous?.attachmentId;
  const normalize = (value: string) => value.normalize('NFC').trim().toLowerCase();
  const { items } = await service.list(owner);
  const files = items.filter(item => item.input.kind === 'document' && item.input.provider === 'local'
    && item.status === 'completed' && normalize(item.input.title) === normalize(attachmentTitle));
  if (files.length !== 1 || (attachmentId && files[0].id !== attachmentId))
    invalid('Choose one exact saved document.');

  return files[0].id;
}

export async function buildMailReview(service: DeskService, owner: string, proposal: MailProposal) {
  const previous = await original(service, owner, proposal);
  const { reviewId: id, revision, savedDraftId: _saved, recipientNames, recipientMode: _mode,
    attachmentTitle: _title, removeAttachment: _remove, ...patch } = proposal;
  const account = mailbox(previous, proposal);
  const people = recipientNames ? await service.resolveAttendees(owner, recipientNames) : [];
  const selected = people.map(person => ({ ...person, provider: 'local' as const }));
  const next = {
    kind: 'draft', ...previous, ...patch, ...account, ...recipients(previous, proposal, selected),
    attachmentId: await resolveAttachment(service, owner, proposal, previous),
    id, revision,
  };
  if (!next.body?.trim()) invalid('Provide the full message before requesting a review.');

  // Omit cleared fields from both the serialized review and the provider preview.
  return deskPrepare.parse(Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)));
}
