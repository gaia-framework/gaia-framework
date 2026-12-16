import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../../shared/types/errorTypes.js';
import { tracker } from '../../proactive-intelligence/domain/continuity/Tracking.js';
import { time, view, type Assignment, type Scope } from '../domain/Assignment.js';
import type { DelegationService } from './DelegationService.js';

const scope = { projectId: z.uuid().optional(), assistantId: z.uuid().optional() };
const signal = {
  ...scope,
  deviceSessionId: z.uuid(),
  sequence: z.int().positive(),
  observedAt: z.iso.datetime({ offset: true }),
  purpose: z.literal('plan'),
};
export const selectContext = z.union([
  z.strictObject({ ...signal, assignmentId: z.uuid(), revision: z.int().positive() }),
  z.strictObject({ ...signal, url: z.string().trim().min(1).max(2048) }),
]);
export const clearContext = z.strictObject({ deviceSessionId: z.uuid(), selectionId: z.uuid() });
export const resolveContext = clearContext.extend(scope);

type Signal = z.infer<typeof selectContext>;
type Receipt = z.infer<typeof clearContext>;
type Resolution = z.infer<typeof resolveContext>;
type Authority = Partial<Pick<DelegationService, 'contextRevision'>> &
  Pick<DelegationService, 'capabilities' | 'read' | 'authorized'> & {
    proof: Pick<DelegationService['proof'], 'observe'>;
  };

type Source = { assignmentId: string; revision: number } | { label: string; fingerprint: string };
type Reference = { source: Source; scope: Scope; expires: number };
export interface SelectionKey {
  userId: string;
  device: string;
  selectionId: string;
}
export interface ContextStorage {
  select(
    key: SelectionKey,
    value: Reference,
    sequence: number,
    now: number,
    expires: number,
  ): Promise<boolean>;
  consume(key: SelectionKey, now: number): Promise<Reference | undefined>;
  clear(key: SelectionKey): Promise<boolean>;
}

const ttl = 60_000;
const unavailable = () => new AppError(404, 'This selection is unavailable. Select it again.');
const changed = () =>
  new AppError(409, 'This selection changed. Review the latest source before continuing.');
const invalid = () => new AppError(400, 'Select a GitHub pull request or release URL.');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: Scope, b: Scope) => a.projectId === b.projectId && a.assistantId === b.assistantId;
const destination = (s: Scope): Scope => ({ projectId: s.projectId, assistantId: s.assistantId });

/** A selector is data. Only a canonical tracker label reaches the existing authorized connector. */
function githubLabel(raw: string) {
  const path = raw.split(/[?#]/, 1)[0];
  const parts = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|releases\/tag)\/([^/]+)\/?$/.exec(path);
  if (!parts) throw invalid();
  const [, repo, kind, value] = parts;
  const label = kind === 'pull' ? `pr ${repo}#${value}` : `release ${repo} ${value}`;
  if (!tracker(label)) throw invalid();
  return label;
}

export class ContextService {
  constructor(
    private readonly store: ContextStorage,
    private readonly authority: Authority,
    private readonly clock = Date.now,
  ) {}

  async select(owner: string, session: string | undefined, signal: Signal) {
    const now = this.clock();
    const key = await this.key(owner, session, { ...signal, selectionId: randomUUID() });
    const observed = Date.parse(signal.observedAt);
    if (observed < now - 30_000 || observed > now + 5_000) throw changed();
    const scope = destination(signal);
    const { title, source } = await this.preview(owner, scope, signal, now);
    const expires = now + ttl;
    if (
      this.clock() >= expires ||
      !(await this.store.select(key, { source, scope, expires }, signal.sequence, now, expires))
    ) {
      throw changed();
    }
    return { selectionId: key.selectionId, title, expiresAt: time(expires) };
  }

  async resolve(owner: string, session: string | undefined, request: Resolution) {
    const selected = await this.store.consume(await this.key(owner, session, request), this.clock());
    if (!selected || !same(selected.scope, request)) throw unavailable();
    const { scope, source, expires } = selected;
    // A claim reserves the original selection. A slow source must never extend its lifetime.
    const stillValid = () => {
      if (!(expires > this.clock())) throw unavailable();
    };
    stillValid();
    if ('assignmentId' in source) {
      const current = await this.assignment(owner, scope, source);
      stillValid();
      return { objective: current.objective, steps: view(current).steps.map((step) => step.label) };
    }
    const fingerprint = await this.verifyLink(owner, scope, source.label, this.clock());
    stillValid();
    if (source.fingerprint !== fingerprint) throw changed();
    return { steps: [source.label] };
  }

  async clear(owner: string, session: string | undefined, request: Receipt) {
    return { cleared: await this.store.clear(await this.key(owner, session, request)) };
  }

  private async key(userId: string, session: string | undefined, request: Receipt): Promise<SelectionKey> {
    const { enabled, context } = this.authority.capabilities;
    if (!session || !enabled || !context) throw unavailable();
    const device = digest(
      JSON.stringify([
        userId,
        session,
        request.deviceSessionId,
        await this.authority.contextRevision?.(userId),
      ]),
    );
    return { userId, device, selectionId: request.selectionId };
  }

  private async assignment(owner: string, scope: Scope, signal: { assignmentId: string; revision: number }) {
    const value = await this.authority.read(owner, signal.assignmentId);
    if (!same(scope, value)) throw unavailable();
    if (value.revision !== signal.revision) throw changed();
    return value;
  }

  private async preview(owner: string, scope: Scope, signal: Signal, now: number) {
    if ('assignmentId' in signal) {
      const { id, revision, objective } = await this.assignment(owner, scope, signal);
      return { title: objective, source: { assignmentId: id, revision } };
    }
    const label = githubLabel(signal.url);
    const fingerprint = await this.verifyLink(owner, scope, label, now);
    return { title: label, source: { label, fingerprint } };
  }

  private async verifyLink(owner: string, scope: Scope, label: string, now: number) {
    await this.authority.authorized(owner, scope);
    // The existing verifier checks destination access, investigation consent, category and repository grants.
    // This transient read is never persisted as an assignment or dispatched to an execution worker.
    const check: Assignment = {
      ...scope,
      id: randomUUID(),
      objective: label,
      permission: 'track',
      status: 'proposed',
      expiresAt: time(now + ttl),
      createdAt: time(now),
      updatedAt: time(now),
      revision: 1,
      steps: [],
      events: [],
      detail: '',
      failures: 0,
      requests: [],
    };
    const result = (await this.authority.proof.observe(owner, check, [label])).get(label);
    if (!result) throw unavailable();
    await this.authority.authorized(owner, scope);
    return digest(JSON.stringify([label, result.done, result.detail]));
  }
}
