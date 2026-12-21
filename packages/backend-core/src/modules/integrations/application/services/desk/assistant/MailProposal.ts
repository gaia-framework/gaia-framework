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

function recipients(previous: DeskInput | undefined, proposal: MailProposal, resolved: Source[]) {
  const selected = [...(proposal.recipientSources ?? []), ...resolved];
  const sources = new Map<string, Source>();
  for (const source of [...(previous?.recipientSources ?? []), ...selected]) {
    const key = addressKey(source.email);
    const earlier = sources.get(key);
    if (earlier && (source.id !== earlier.id || source.provider !== earlier.provider
      || source.providerAccountId !== earlier.providerAccountId || source.version !== earlier.version))
      invalid('Select a single current contact for this address.');
    sources.set(key, source);
  }
  const replace = proposal.recipientMode === 'replace';
  // A named or connected contact supplies To even without a literal address list.
  const supplied = proposal.to ?? (selected.length ? [] : undefined);
  const explicit = addresses(previous?.to, supplied, replace);
  const to = (explicit ?? []).map(email => sources.get(addressKey(email))?.email ?? email);
  for (const source of selected) {
    if (!to.includes(source.email)) to.push(source.email);
  }
  const linked = [...sources.values()].filter(source => to.includes(source.email));

  return {
    to,
    cc: addresses(previous?.cc, proposal.cc, replace),
    bcc: addresses(previous?.bcc, proposal.bcc, replace),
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
