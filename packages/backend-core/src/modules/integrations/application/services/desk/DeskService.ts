import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { privateDeskProposal } from '../../../../../shared/integrations/DeskPreparation.js';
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
import { ApprovedExternalOperationService } from '../ApprovedExternalOperationService.js';
import { operationKey as keyFor, recoverDeskItem } from './DeskRecovery.js';
import { DeskAccess, withDeskDispatch } from './DeskAccess.js';
import { validateDesk, permissions, readPermission, requireDeskWrite } from './DeskPolicy.js';

const day = 86400000;
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
type RecipientSource = NonNullable<DeskInput['recipientSources']>[number];

function documentEvidence(document: DeskDocument) {
  const hash = createHash('sha256').update(document.bytes).digest('hex');

  return document.name + ' · ' + document.bytes.byteLength + ' bytes · SHA-256 ' + hash;
}

function stale(): never {
  throw new AppError(409, 'This review is no longer current. Refresh and review the changes.');
}

function requirePending(item: DeskItem, revision?: number) {
  if (item.status !== 'pending' || item.revision !== revision || Date.parse(item.expiresAt) <= Date.now()) stale();
}

function parts(input: DeskInput) {
  return input.kind === 'organize' ? input.ids!.map(id => ({ ...input, ids: [id] })) : [input];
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
    const { kind, title, format, email, body } = privateDeskProposal.parse(draft);
    const base = { title, provider: 'local' as const };
    const input: DeskInput = kind === 'contact'
      ? { ...base, kind, ...(email ? { email } : {}) }
      : kind === 'draft'
        ? { ...base, kind, ...(body ? { body } : {}), ...(email ? { to: [email] } : {}) }
        : { ...base, kind, body, format: format ?? 'text' };
    const key = digest([userId, conversationId, input]);

    const item = await this.prepare(userId, input, key);

    return { status: 'pending' as const, reviewId: item.id };
  }

  async list(userId: string) {
    const rows = await this.repository.list(userId);
    const items = await Promise.all(rows.map(row => recoverDeskItem(this.repository, userId, row, this.meters)));
    const contacts = items.filter(item => item.status === 'completed' && item.input.provider === 'local'
      && item.input.kind === 'contact' && !item.input.resourceId).map(({ id, input, digest: version }) => ({
      id, title: input.title, kind: 'contact', version, email: input.email, alias: input.alias, phone: input.phone,
      detail: [input.alias, input.email, input.phone].filter(Boolean).join(' · '),
    }));

    return { items, contacts };
  }

  async get(userId: string, id: string) {
    const row = await this.repository.get(userId, id);
    const item = row && await recoverDeskItem(this.repository, userId, row, this.meters);
    if (!item || Date.parse(item.expiresAt) <= Date.now()) throw new AppError(404, 'Review unavailable or expired.');

    return item;
  }

  async download(userId: string, id: string) {
    const item = await this.get(userId, id);
    if (item.status !== 'completed' || item.input.kind !== 'document' || item.input.provider !== 'local')
      throw new AppError(404, 'Select a saved private document.');

    return observeDesk(this.meters, 'document', async () => {
      const document = await this.renderer.render(item.input);
      if (!item.details.includes(documentEvidence(document)))
        throw new AppError(409, 'The exported file differs from the saved review. Review a new copy before using it.');

      return document;
    });
  }

  search(userId: string, query: DeskSearch) {
    return observeDesk(this.meters, 'lookup', () => this.access.use(
      userId, query, [readPermission(query)], ({ token }) => this.gateway.search(token, query),
    ));
  }

  private async artifact(userId: string, input: DeskInput) {
    if (input.attachmentId) return this.download(userId, input.attachmentId);
    if (input.kind === 'document') return observeDesk(this.meters, 'document', () => this.renderer.render(input));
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

  private connectedContact(userId: string, source: RecipientSource, contactTokens?: ReadonlyMap<string, string>) {
    if (source.provider === 'microsoft' && contactTokens) {
      const token = contactTokens.get(source.providerAccountId!);
      if (!token) stale();

      return this.gateway.contact(token, false, source.id);
    }

    return this.access.use(userId, source, ['contacts.read'], ({ token }) =>
      this.gateway.contact(token, source.provider === 'google', source.id));
  }

  private async checkRecipients(userId: string, input: DeskInput, contactTokens?: ReadonlyMap<string, string>) {
    for (const source of input.recipientSources ?? []) {
      if (source.provider === 'local') {
        const contact = await this.get(userId, source.id);
        if (contact.input.kind !== 'contact' || contact.input.provider !== 'local' || contact.input.resourceId
          || contact.status !== 'completed' || contact.input.email !== source.email || contact.digest !== source.version) stale();
      } else {
        const contact = await this.connectedContact(userId, source, contactTokens);
        if (contact.id !== source.id || contact.version !== source.version || contact.email !== source.email) stale();
      }
    }
  }

  private async preview(userId: string, input: DeskInput, document?: DeskDocument) {
    await this.checkRecipients(userId, input);
    const details: string[] = [];
    if (input.recipientSources?.length) {
      details.push('Selected contacts · ' + input.recipientSources.map(source => source.email + ' (' + source.provider + ')').join(', '));
    }
    if (document) details.push(documentEvidence(document));
    if (input.provider === 'local') {
      if (input.kind === 'compare') return this.compare(userId, input.ids!);
      if (input.resourceId) {
        const original = await this.get(userId, input.resourceId);
        if (original.status !== 'completed' || original.input.provider !== 'local' || original.input.kind !== 'contact'
          || original.digest !== input.version || original.input.resourceId) stale();
        details.push('Replace private contact: ' + [original.input.title, original.input.email,
          original.input.phone, original.input.alias].filter(Boolean).join(' · '));
      }

      return ['Private to your GAIA account', ...details];
    }

    return this.access.use(userId, input, permissions(input), async ({ token, sender }) => {
      details.push(input.provider + ' · ' + sender);
      for (const part of parts(input)) {
        const preview = await this.gateway.inspect({ input: part, sender, token, document });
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
    validateDesk(input);
    this.requireEnabled(input);
    if (Boolean(id) !== Boolean(revision)) stale();
    const previous = id ? await this.get(userId, id) : undefined;
    if (previous) requirePending(previous, revision);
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
        receipts.push(label + (failed ? 'Not completed' : 'Outcome unknown. Check the provider before retrying.'));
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

    return this.operations.execute(identity, context, authorizeDispatch, mark => withDeskDispatch(
      this.access, userId, input, permissions(input), context.abortSignal, async ({ token, sender, verify }, contactTokens) => {
        const data = { input, token, sender, document };
        const details = await this.gateway.inspect(data);
        const header = Number(!!document) + Number(!!input.recipientSources?.length);
        const offset = header + 1 + index * details.length;
        if (item.details[header] !== input.provider + ' · ' + sender
          || item.details.length !== header + 1 + parts(item.input).length * details.length
          || digest(item.details.slice(offset, offset + details.length)) !== digest(details)) stale();
        const message = await this.gateway.apply(data, operationKey, async () => {
          await this.checkRecipients(userId, input, contactTokens);
          await verify();
          await authorizeDispatch();
          context.abortSignal.throwIfAborted();
          mark();
        }, item.details);

        return { message };
      },
    ));
  }

  private async finish(userId: string, current: DeskItem, status: DeskItem['status'], result: string) {
    const saved = status === 'completed' && current.input.provider === 'local';
    const expiresAt = saved && !current.input.resourceId ? retainedDeskExpiry : receiptExpiry(status);
    const item = { ...current, status, result, expiresAt };
    if (saved && current.input.resourceId) {
      const original = await this.get(userId, current.input.resourceId);
      if (original.digest !== current.input.version) stale();
      const { resourceId: _resourceId, version: _version, ...input } = current.input;
      const replacement = { ...original, revision: original.revision + 1, input, digest: digest([userId, item.digest, input]) };
      await this.repository.replaceContact(userId, original, replacement, current, item);
    } else {
      await this.repository.save(userId, item, current);
    }

    return item;
  }
}
