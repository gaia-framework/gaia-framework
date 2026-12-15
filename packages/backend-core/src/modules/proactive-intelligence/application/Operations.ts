import { randomUUID } from 'node:crypto';
import { AppError } from '../../../shared/types/errorTypes.js';
import { day, iso, type Candidate, type InsightSettings, type Scope } from '../domain/Insight.js';
import type { Account, Repository, SourceDiagnostic, Sources } from './Ports.js';
import { destination, historyId } from './Selection.js';
import { visible } from '../domain/CategoryPolicy.js';

export interface Review extends Partial<Scope> {
  revision: number;
}
export interface ImportSelection extends Review {
  previewId: string;
  ids: string[];
}
export interface ImportGrant extends Scope {
  id: string;
  source: string;
  expires: number;
}
export interface HistoryPreview extends Scope {
  id: string;
  userId: string;
  revision: number;
  expires: number;
  ids: string[];
}
export interface Diagnostics {
  lastSweepAt: string | null;
  pending: number;
  staleLease: boolean;
  modelRequests: number;
  interruptions: number;
  sources: { source: string; status: string; checkedAt: string; retryAt: string | null }[];
}
export interface OperationsStore {
  preview(review: HistoryPreview): Promise<void>;
  approve(a: Account, s: Scope, previewId: string, items: ImportGrant[], now: number): Promise<boolean>;
  diagnostics(a: Account, now: number): Promise<Diagnostics>;
  record(a: Account, lease: string, events: SourceDiagnostic[], now: number, success: boolean): Promise<void>;
}
const stale = () => new AppError(409, 'The selection changed. Preview again.');
const disabled = () => new AppError(404, 'History unavailable');

export function grantFor(c: Candidate): ImportGrant {
  const { source, observedAt } = c.evidence[0];
  const id = historyId(c);
  return {
    ...destination(c),
    source,
    id,
    expires: Math.min(Date.parse(observedAt) + 30 * day, Date.parse(c.expiresAt)),
  };
}
export function imported(c: Candidate): Candidate {
  return {
    ...c,
    key: 'history:' + c.key,
    urgent: false,
    actions: [],
    historical: true,
    why: 'You selected this earlier commitment for review. Its completion has not been verified.',
  };
}

export class InsightOperations {
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
  ) {}
  private canReview(a: Account) {
    return (
      this.config.enabled &&
      !this.config.shadow &&
      !a.settings.shadow &&
      this.config.memoryEnabled &&
      visible(this.config, 'commitment') &&
      a.settings.enabled &&
      !a.settings.paused &&
      a.settings.categories.includes('commitment')
    );
  }

  private async review(userId: string, request: Review) {
    const a = await this.db.account(userId);
    if (a.revision !== request.revision) throw stale();
    if (!this.canReview(a) || !this.sources.history || !this.db.operations) throw disabled();
    const scope = destination(request);
    if (!(await this.sources.valid(userId, scope))) throw disabled();
    const items = await this.sources.history(a, scope, this.clock());
    if (!(await this.sources.valid(userId, scope)) || (await this.db.account(userId)).revision !== a.revision)
      throw stale();
    return { a, scope, items, store: this.db.operations };
  }
  async preview(userId: string, request: Review) {
    const { a, scope, items, store } = await this.review(userId, request);
    const importedIds = new Set(a.imports?.map((x) => x.id));
    const entries = items
      .map((c) => ({
        id: grantFor(c).id,
        title: c.title,
        summary: c.summary,
        source: c.evidence[0].source,
        observedAt: c.evidence[0].observedAt,
      }))
      .filter((x) => !importedIds.has(x.id))
      .slice(0, 50);
    const expires = this.clock() + 300000;
    const previewId = randomUUID();
    await store.preview({
      ...scope,
      userId,
      id: previewId,
      revision: a.revision,
      expires,
      ids: entries.map((x) => x.id),
    });
    return { previewId, expiresAt: iso(expires), items: entries };
  }
  async confirm(userId: string, request: ImportSelection) {
    const { a, scope, items, store } = await this.review(userId, request);
    if (!request.ids.length || new Set(request.ids).size !== request.ids.length) throw stale();
    const selected = items.map(grantFor).filter((x) => request.ids.includes(x.id));
    if (
      selected.length !== request.ids.length ||
      !(await store.approve(a, scope, request.previewId, selected, this.clock()))
    )
      throw stale();
    return { imported: selected.length };
  }
  async diagnostics(userId: string) {
    if (!this.config.enabled || !this.db.operations) throw disabled();
    const a = await this.db.account(userId);
    const result = await this.db.operations.diagnostics(a, this.clock());
    if ((await this.db.account(userId)).revision !== a.revision) throw stale();
    return result;
  }
}
