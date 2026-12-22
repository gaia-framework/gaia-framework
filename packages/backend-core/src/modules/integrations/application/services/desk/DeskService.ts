import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { privateDeskProposal, type DeskAttendee } from '../../../../../shared/integrations/DeskPreparation.js';
import { createHash, randomUUID } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { observeDesk, type DeskMeters } from './DeskMetrics.js';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type { DeskRepository } from '../../../domain/ports/repositories/DeskRepository.js';
import type { DeskGateway } from '../../ports/providers/DeskGateway.js';
import type { DeskRenderer } from '../../ports/providers/DeskRenderer.js';
import { receiptExpiry, retainedDeskExpiry, type DeskDecision, type DeskDocument, type DeskInput, type DeskItem, type DeskSearch } from '../../../domain/models/Desk.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { ApprovedExternalOperationFailure } from '../../../../../shared/integrations/ApprovedExternalOperationFailure.js';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { sameMailbox } from '../../../../../shared/integrations/MailAddress.js';
import { ApprovedExternalOperationService } from '../ApprovedExternalOperationService.js';
import { operationKey as keyFor, recoverDeskItem } from './DeskRecovery.js';
import { type ContactAccounts, DeskAccess, withDeskDispatch } from './DeskAccess.js';
import { validateDesk, permissions, readPermission, requireDeskWrite, retainMailContacts } from './DeskPolicy.js';

const reportLayout = 'Word report · Headings, bullet lists and simple tables. Other text stays literal.';

function isReport(input: DeskInput) {
  return input.provider === 'local' && input.kind === 'document' && input.format === 'docx' && input.body?.startsWith('# ');
}

const day = 86400000;
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
type RecipientSource = NonNullable<DeskInput['recipientSources']>[number];

function documentEvidence(document: DeskDocument) {
  const hash = createHash('sha256').update(document.bytes).digest('hex');

  return document.name + ' · ' + document.bytes.byteLength + ' bytes · SHA-256 ' + hash;
}

function failedReceipt(code?: string) {
  if (code === 'desk_onedrive_private_folder_required')
    return 'OneDrive may have created the GAIA app folder. Its privacy could not be verified. Nothing was saved inside it. Choose a private destination.';
  if (code === 'desk_onedrive_license_required')
    return 'Choose a Microsoft account with OneDrive access or ask your administrator for a SharePoint Online license.';

  return 'Not completed';
}

function stale(): never {
  throw new AppError(409, 'This review is no longer current. Refresh and review the changes.');
}

// The contact account already handled its own rejection. A nested 401 must not
// be interpreted as a rejection of the enclosing Gmail sender's credentials.
function isolateContactRejection(error: unknown): never {
  if (error instanceof ExternalProviderRejection && error.statusCode === 401)
    throw new AppError(403, 'Reconnect the selected contact account.', { code: 'desk_reconnect_required' });

  throw error;
}

function requirePending(item: DeskItem, revision?: number) {
  if (item.status !== 'pending' || item.revision !== revision || Date.parse(item.expiresAt) <= Date.now()) stale();
}

function parts(input: DeskInput) {
  return input.kind === 'organize' ? input.ids!.map(id => ({ ...input, ids: [id] })) : [input];
}

// A provider read may outlive its grant. Verify before exposing or retaining its result.
async function verifiedRead<T>(pending: Promise<T>, verify: () => Promise<void>) {
  const result = await pending;
  await verify();

  return result;
}

@injectable()
export class DeskService {
  constructor(
    @inject(IntegrationTypes.DeskRepository) private readonly repository: DeskRepository,
    @inject(IntegrationTypes.DeskAccess) private readonly access: DeskAccess,
    @inject(IntegrationTypes.DeskGateway) private readonly gateway: DeskGateway,
    @inject(IntegrationTypes.DeskRenderer) private readonly renderer: DeskRenderer,
    @inject(IntegrationTypes.ApprovedExternalOperationService) private readonly operations: ApprovedExternalOperationService,
    @inject(SharedTypes.ConfigService) private readonly config: Pick<ConfigService, 'getOptionalBoolean'>,
    @inject(CoreTypes.MetricsService) @optional() private readonly meters?: DeskMeters,
  ) {}

  private requireEnabled(input: DeskInput) {
    requireDeskWrite(input, setting => this.config.getOptionalBoolean(setting) === true);
  }

  async propose(userId: string, conversationId: string, draft: unknown) {
    const { kind, title, format, email, body, replyBody, replySubject, recipientName } = privateDeskProposal.parse(draft);
    const base = { title, provider: 'local' as const };
    const input: DeskInput = kind === 'contact'
      ? { ...base, kind, ...(email ? { email } : {}) }
      : kind === 'draft'
        ? { ...base, kind, ...(body ? { body } : {}), ...(email ? { to: [email] } : {}) }
        : { ...base, kind, body, format: format ?? 'text', ...(replySubject || replyBody ? { replySubject, replyBody } : {}) };
    if (recipientName) {
      const source = this.matchInIndex(await this.list(userId), recipientName);
      if (!source) throw new AppError(422, 'Select the exact contact and address in Personal desk.');
      input.to = [source.email];
      input.recipientSources = [source];
    }
    const item = await this.proposeReview(userId, conversationId, input);

    return { status: 'pending' as const, reviewId: item.id };
  }

  async proposeReview(userId: string, conversationId: string, input: DeskInput & { id?: string; revision?: number }) {
    // Revisions use the same conditional save as the editor. Only new proposals need a deduplication key.
    const direct = input.id || input.kind === 'summary' || input.kind === 'compare';
    const key = direct ? undefined : digest([userId, conversationId, input]);

    return this.prepare(userId, input, key);
  }

  async resolveAttendees(userId: string, names: string[]) {
    const index = await this.list(userId);
    const attendees = names.map(name => {
      const person = this.matchInIndex(index, name);
      if (!person) throw new AppError(422, 'Choose a single verified email for each calendar guest.');

      return { id: person.id, email: person.email, version: person.version };
    });
    await this.verifyAttendees(userId, attendees);

    return attendees;
  }

  async verifyAttendees(userId: string, contacts: DeskAttendee[]) {
    const recipientSources = contacts.map(person => ({ ...person, provider: 'local' as const }));
    const input: DeskInput = { provider: 'local', kind: 'draft', title: 'Guests', recipientSources };
    return this.checkRecipients(userId, input);
  }

  private matchInIndex(
    { contacts }: Awaited<ReturnType<DeskService['list']>>, name: string,
  ): RecipientSource | undefined {
    const normalize = (value?: string) => value?.normalize('NFC').trim().toLowerCase();
    const wanted = normalize(name);
    const matches = contacts.filter(row => normalize(row.alias) === wanted || normalize(row.title) === wanted);
    const [person] = matches;
    if (matches.length !== 1 || !person.email || person.otherEmails?.length) return undefined;

    return { provider: 'local', id: person.id, version: person.version, email: person.email };
  }

  async list(userId: string) {
    const rows = await this.repository.list(userId);
    const items = await Promise.all(rows.map(row => recoverDeskItem(this.repository, userId, row, this.meters)));
    const contacts = items.filter(item => item.status === 'completed' && item.input.provider === 'local'
      && item.input.kind === 'contact' && !item.input.resourceId).map(({ id, input, digest: version }) => ({
      id, title: input.title, kind: 'contact', version, email: input.email, alias: input.alias, phone: input.phone,
      otherEmails: input.otherEmails, importantDate: input.importantDate, relationship: input.relationship,
      detail: [input.alias, input.email, ...(input.otherEmails ?? []), input.phone, input.relationship, input.importantDate].filter(Boolean).join(' · '),
    }));

    return { items, contacts };
  }

  async get(userId: string, id: string) {
    const row = await this.repository.get(userId, id);
    const item = row && await recoverDeskItem(this.repository, userId, row, this.meters);
    if (!item || Date.parse(item.expiresAt) <= Date.now()) throw new AppError(404, 'Review unavailable or expired.');

    return item;
  }

  async messageLink(userId: string, target: Pick<DeskSearch, 'provider' | 'providerAccountId'> & { messageId: string }) {
    const google = target.provider === 'google';

    return this.access.use(userId, target, [google ? 'gmail.read' : 'outlook.read'], async ({ token, sender, verify }) => {
      if (!this.gateway.messageLink) throw new AppError(422, 'Open the message in your mailbox.');
      const url = await verifiedRead(this.gateway.messageLink(token, google, sender, target.messageId), verify);

      return { url };
    });
  }

  async checkDraft(userId: string, id: string) {
    const { status, input, result } = await this.get(userId, id);
    if (status !== 'completed' || input.provider === 'local' || input.kind !== 'draft' || !result)
      throw new AppError(400, 'Choose a completed mailbox draft.');
    const google = input.provider === 'google';

    return this.access.use(userId, input, google ? ['gmail.read', 'gmail.drafts'] : ['outlook.read', 'outlook.drafts'],
      async ({ token, verify }) => {
        const status = this.gateway.checkDraft
          ? await verifiedRead(this.gateway.checkDraft(token, input, result), verify) : 'unavailable';

        return { status };
      });
  }

  async download(userId: string, id: string) {
    const item = await this.get(userId, id);
    if (item.status !== 'completed' || item.input.kind !== 'document' || item.input.provider !== 'local')
      throw new AppError(404, 'Select a saved private document.');

    return observeDesk(this.meters, 'document', async () => {
      const document = await this.renderer.render(item.input, item.details.includes(reportLayout));
      if (!item.details.includes(documentEvidence(document)))
        throw new AppError(409, 'The exported file differs from the saved review. Review a new copy before using it.');

      return document;
    });
  }

  search(userId: string, query: DeskSearch) {
    return observeDesk(this.meters, 'lookup', () => this.access.use(userId, query, [readPermission(query)], async access => {
      const result = await verifiedRead(this.gateway.search(access.token, query), access.verify);
      if (query.source !== 'mail') return result;

      // A sent alias can be read, but reply tracking binds to the connected mailbox.
      const entries = result.entries.map(entry => entry.followUpEmail && !sameMailbox(entry.email, access.sender)
        ? { ...entry, followUpEmail: undefined }
        : entry);

      return { ...result, entries };
    }));
  }

  private async artifact(userId: string, input: DeskInput) {
    if (input.sourceDocumentId) {
      const source = await this.get(userId, input.sourceDocumentId);
      const { kind, provider, title, body, format } = source.input;
      if (source.status !== 'completed' || kind !== 'document' || provider !== 'local') stale();
      if (input.provider !== 'local') {
        if (input.title !== title || input.body !== body || (input.format ?? 'text') !== (format ?? 'text'))
          throw new AppError(409, 'Save changes privately before copying this document to a connected account.');

        return this.download(userId, source.id);
      }
    }
    if (input.attachmentId) return this.download(userId, input.attachmentId);
    if (input.kind === 'document') return observeDesk(this.meters, 'document', () => this.renderer.render(input, isReport(input)));
  }

  private async compare(userId: string, ids: string[]) {
    const sources = await Promise.all(ids.map(id => this.get(userId, id)));
    if (sources.some(record => record.input.kind !== 'document' || record.status !== 'completed'
      || record.input.provider !== 'local')) throw new AppError(400, 'Choose two private documents.');

    const [left, right] = sources.map(item => item.input.body!.split(/\r?\n/));
    const differences: string[] = [];
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
      if (left[index] === right[index]) continue;
      if (differences.length >= 200) throw new AppError(422, 'Too many differences to display safely.');
      differences.push('Line ' + (index + 1) + '\n− ' + (left[index] ?? '') + '\n+ ' + (right[index] ?? ''));
    }

    return [
      sources.map(source => source.input.title).join(' → '),
      'Comparing saved text only. Formatting is excluded.',
      ...(differences.length ? differences : ['No text differences']),
    ];
  }

  private connectedContact(
    userId: string,
    source: RecipientSource,
    grants: Map<string, () => Promise<void>>,
    contactAccounts?: ContactAccounts,
  ) {
    if (source.provider === 'microsoft' && contactAccounts) {
      const account = contactAccounts.get(source.providerAccountId!);
      if (!account) stale();

      return this.gateway.contact(account.token, false, source.id).catch(account.reject);
    }

    return this.access.use(userId, source, ['contacts.read'], async ({ token, verify, verifyGrant }) => {
      const contact = await verifiedRead(this.gateway.contact(token, source.provider === 'google', source.id), verify);
      const key = JSON.stringify([source.provider, source.providerAccountId]);
      if (!grants.has(key)) grants.set(key, verifyGrant ?? verify);

      return contact;
    });
  }

  // Resolve private nicknames before acquiring provider leases. A link can only target
  // one connected contact, so there is no recursive chain of aliases to follow.
  private async resolveRecipients(userId: string, input: DeskInput) {
    const ids = (input.recipientSources ?? []).filter(source => source.provider === 'local').map(source => source.id);
    const saved = ids.length ? await this.repository.contactsById(userId, ids) : undefined;
    const resolved: RecipientSource[] = [];
    for (const source of input.recipientSources ?? []) {
      if (source.provider !== 'local') {
        resolved.push(source);
        continue;
      }
      const contact = saved?.get(source.id);
      if (!contact) stale();
      const record = contact.input;
      if (record.kind !== 'contact' || record.provider !== 'local' || record.resourceId
        || contact.status !== 'completed' || contact.digest !== source.version
        || ![record.email, ...(record.otherEmails ?? [])].includes(source.email)) stale();
      resolved.push(...(record.recipientSources ?? []));
    }

    return resolved;
  }

  private async checkRecipients(userId: string, input: DeskInput, contactAccounts?: ContactAccounts) {
    const resolved = await this.resolveRecipients(userId, input);
    const grants = new Map<string, () => Promise<void>>();
    for (const source of resolved) {
      const contact = await this.connectedContact(userId, source, grants, contactAccounts);
      if (contact.id !== source.id || contact.version !== source.version
        || ![contact.email, ...(contact.otherEmails ?? [])].includes(source.email)) stale();
    }

    // Earlier lookups can lose access while we wait for another contact or the
    // sender. Accounts still held by withDeskDispatch are checked with the sender.
    return async () => {
      await Promise.all(Array.from(grants.values(), verify => verify()));
      await this.resolveRecipients(userId, input);
    };
  }

  private async preview(userId: string, input: DeskInput, document?: DeskDocument) {
    await this.checkRecipients(userId, input);
    const details: string[] = [];
    if (input.recipientSources?.length) {
      details.push('Selected contacts · ' + input.recipientSources.map(source => source.email + ' (' + source.provider + ')').join(', '));
    }
    if (document) details.push(documentEvidence(document));
    if (input.sourceDocumentId) {
      const source = await this.get(userId, input.sourceDocumentId);
      details.push('New copy of ' + source.input.title + ' · Original unchanged');
      if (input.provider === 'local' && input.body !== source.input.body)
        details.push('Previous text\n' + source.input.body);
    }
    if (isReport(input)) details.push(reportLayout);
    if (input.replySubject) details.push('Suggested email only. Choose recipients and review separately before sending.');
    if (input.provider === 'local') {
      if (input.kind === 'compare') return this.compare(userId, input.ids!);
      if (input.resourceId) {
        const original = await this.get(userId, input.resourceId);
        if (original.status !== 'completed' || original.input.provider !== 'local' || original.input.kind !== 'contact'
          || original.digest !== input.version || original.input.resourceId) stale();
        details.push('Replace private contact: ' + [original.input.title, original.input.email,
          ...(original.input.otherEmails ?? []), original.input.phone, original.input.alias, original.input.relationship, original.input.importantDate].filter(Boolean).join(' · '));
      }

      return ['Private to your GAIA account', ...details];
    }

    return this.access.use(userId, input, permissions(input), async ({ token, sender, verify }) => {
      details.push(input.provider + ' · ' + sender);
      for (const part of parts(input)) {
        const preview = await verifiedRead(this.gateway.inspect({ input: part, sender, token, document }), verify);
        details.push(...preview);
      }

      return details;
    });
  }

  async prepare(userId: string, request: DeskInput & { id?: string; revision?: number }, proposalKey?: string) {
    return observeDesk(this.meters, 'preview', () => this.prepareItem(userId, request, proposalKey), item => item.status);
  }

  private async prepareItem(userId: string, request: DeskInput & { id?: string; revision?: number }, proposalKey?: string) {
    const { id, revision, ...input } = request;
    if (input.kind === 'contact' && input.provider === 'local' && input.resourceId) {
      const previousContact = await this.get(userId, input.resourceId);
      if (previousContact.input.kind !== 'contact' || previousContact.input.provider !== 'local') stale();
      const linked = previousContact.input.recipientSources;
      if (linked?.length && !input.recipientSources) input.recipientSources = linked;
    }
    if (Boolean(id) !== Boolean(revision)) stale();
    const previous = id ? await this.get(userId, id) : undefined;
    if (previous) requirePending(previous, revision);
    retainMailContacts(input, previous?.input);
    validateDesk(input);
    this.requireEnabled(input);
    const details = await this.preview(userId, input, await this.artifact(userId, input));
    const readOnly = input.kind === 'summary' || input.kind === 'compare';
    const review = {
      id: id ?? randomUUID(),
      revision: (revision ?? 0) + 1,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + day).toISOString(),
      input, details,
    };
    const item: DeskItem = { ...review, status: readOnly ? 'completed' : 'pending', digest: digest([userId, review]) };
    if (proposalKey) return this.repository.propose(userId, item, proposalKey);
    await this.repository.save(userId, item, previous);

    return item;
  }

  async decide(userId: string, id: string, decision: DeskDecision) {
    return observeDesk(this.meters, 'decision', () => this.decideItem(userId, id, decision), item => item.status);
  }

  private async decideItem(userId: string, id: string, decision: DeskDecision) {
    const item = await this.get(userId, id);
    requirePending(item, decision.revision);
    if (decision.reviewVersion !== 1 || decision.digest !== item.digest) stale();
    if (decision.decision === 'cancel') return this.finish(userId, item, 'cancelled', 'Canceled');
    if (decision.decision !== 'approve') stale();
    this.requireEnabled(item.input);

    const document = await this.artifact(userId, item.input);
    const current = await this.preview(userId, item.input, document);
    requirePending(item, decision.revision);
    if (digest(current) !== digest(item.details)) stale();
    if (item.input.provider === 'local') return this.finish(userId, item, 'completed', 'Saved privately');

    const claim: DeskItem = { ...item, status: 'dispatching' };
    await this.repository.save(userId, claim, item);

    return this.execute(userId, claim, document);
  }

  private async execute(userId: string, claim: DeskItem, document?: DeskDocument) {
    const receipts: string[] = [];
    const targets = parts(claim.input);
    for (const [index, part] of targets.entries()) {
      const label = targets.length === 1 ? '' : 'Message ' + (index + 1) + ' · ';
      try {
        const result = await this.dispatch(userId, claim, part, index, document);
        receipts.push(label + result.message);
      } catch (error) {
        const failed = error instanceof ApprovedExternalOperationFailure && error.outcome === 'not_executed';
        receipts.push(label + (failed ? failedReceipt(error.code) : 'Outcome unknown. Check the provider before retrying.'));
        if (index + 1 < targets.length) receipts.push('Remaining messages skipped.');

        return this.finish(userId, claim, failed ? 'failed' : 'unknown', receipts.join('\n'));
      }
    }

    return this.finish(userId, claim, 'completed', receipts.join('\n'));
  }

  private async dispatch(userId: string, item: DeskItem, input: DeskInput, index: number, document?: DeskDocument) {
    if (input.provider === 'local') stale();
    const operationKey = keyFor(item, index);
    const identity = {
      operationKey, userId, provider: input.provider, providerAccountId: input.providerAccountId!,
      digest: item.digest, operation: 'desk.' + input.kind,
    };
    const authorizeDispatch = async () => {
      this.requireEnabled(input);
      const current = await this.get(userId, item.id);
      if (current.status !== 'dispatching' || current.digest !== item.digest) stale();
    };
    const context = { operationKey, approvedDigest: item.digest, abortSignal: AbortSignal.timeout(90000), authorizeDispatch };

    return this.operations.execute(identity, context, authorizeDispatch, async mark => withDeskDispatch(
      this.access, userId, { ...input, recipientSources: await this.resolveRecipients(userId, input) }, permissions(input), context.abortSignal, async ({ token, sender, verify }, contactAccounts) => {
        const data = { input, token, sender, document };
        const details = await this.gateway.inspect(data);
        const header = Number(!!document) + Number(!!input.recipientSources?.length) + Number(!!input.sourceDocumentId);
        const offset = header + 1 + index * details.length;
        if (item.details[header] !== input.provider + ' · ' + sender
          || item.details.length !== header + 1 + parts(item.input).length * details.length
          || digest(item.details.slice(offset, offset + details.length)) !== digest(details)) stale();
        const message = await this.gateway.apply(data, operationKey, async () => {
          const recheck = await this.checkRecipients(userId, input, contactAccounts).catch(isolateContactRejection);
          await verify();
          await authorizeDispatch();
          await recheck().catch(isolateContactRejection);
          context.abortSignal.throwIfAborted();
          mark();
        }, item.details);

        return { message };
      },
    ), { reportCancellation: true });
  }

  private async finish(userId: string, current: DeskItem, status: DeskItem['status'], result: string) {
    const saved = status === 'completed' && current.input.provider === 'local';
    const expiresAt = saved && !current.input.resourceId ? retainedDeskExpiry : receiptExpiry(status);
    const item = { ...current, status, result, expiresAt };
    if (saved && current.input.resourceId) {
      const original = await this.get(userId, current.input.resourceId);
      if (original.digest !== current.input.version) stale();
      const { resourceId: _resourceId, version: _version, ...input } = current.input;
      const replacement = { ...original, revision: original.revision + 1, input, details: ['Private to your GAIA account'], digest: digest([userId, item.digest, input]) };
      await this.repository.replaceContact(userId, original, replacement, current, item);
    } else {
      await this.repository.save(userId, item, current);
    }

    return item;
  }
}
