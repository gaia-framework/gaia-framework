import { interruptionHold } from './Availability.js';
import { AppError } from '../../../shared/types/errorTypes.js';
import { iso, type InsightSettings, type Preferences, type Scope } from '../domain/Insight.js';
import type { Account, Item, Repository, Sources } from './Ports.js';
import { digest, destination, prioritize, type Match } from './Selection.js';
import { localTime } from '../domain/Timing.js';
import { explain, type Interruptions } from '../domain/Interruption.js';
import type { QuietRequest } from './Inputs.js';

export type ChangeReason = 'items' | 'preferences' | 'review' | 'withdrawal';
export type Revision = { revision: number; at: string; reason: string };
export interface ReviewStore {
  visit(userId: string, scope: Scope): Promise<number | null>;
  acknowledge(a: Account, scope: Scope, previous: number | null, rows: Item[], now: number): Promise<boolean>;
  usage(userId: string, date: string, now: number, ids: string[]): Promise<Interruptions>;
  revisions(userId: string, id: string): Promise<Revision[]>;
}

const stale = () => new AppError(409, 'These updates changed. Review them again.');
function group(item: Match) {
  if (item.candidate.urgent) return 0;
  return item.candidate.classification === 'suggestion' ? 2 : 1;
}

export class InsightReview {
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
    private readonly current: (a: Account, scope: Scope, now: number) => Promise<Match[]>,
    private readonly display: (a: Account, m: Match, now: number) => Promise<unknown>,
  ) {}

  private async permitted(a: Account, scope: Scope) {
    if (
      !this.config.enabled ||
      this.config.shadow ||
      a.settings.shadow ||
      !a.settings.enabled ||
      a.settings.paused
    )
      return false;
    if (scope.projectId && !a.settings.sources.includes('project:' + scope.projectId)) return false;
    if (scope.assistantId && !a.settings.sources.includes('assistant:' + scope.assistantId)) return false;
    return this.sources.valid(a.userId, scope);
  }

  private async assertCurrent(a: Account, scope: Scope) {
    if (!(await this.permitted(a, scope)) || (await this.db.account(a.userId)).revision !== a.revision)
      throw stale();
  }

  private async snapshot(userId: string, selection: Partial<Scope>) {
    const scope = destination(selection);
    const a = await this.db.account(userId);
    const now = this.clock();
    const permitted = await this.permitted(a, scope);
    const entries = prioritize(
      permitted ? await this.current(a, scope, now) : [],
      a,
      now,
      this.config.personalizationEnabled,
    )
      .filter(({ row }) => row.reviewedDigest !== row.digest)
      .sort(
        (a, b) =>
          group(a) - group(b) || b.row.updatedAt - a.row.updatedAt || a.row.id.localeCompare(b.row.id),
      );
    const page = entries.slice(0, 30);
    const previous = permitted ? await this.db.review.visit(userId, scope) : null;
    const rows = page.map(({ row }) => row);
    // Bind the review to the exact page, owner, destination, epoch and prior
    // visit. No client-supplied time advances the server watermark.
    const checkpoint = rows.length
      ? digest([userId, scope, a.revision, previous, rows.map((r) => [r.id, r.revision, r.digest])])
      : null;
    return { a, scope, now, previous, page, rows, checkpoint, remaining: entries.length - page.length };
  }

  async catchUp(userId: string, selection: Partial<Scope>) {
    const { a, scope, now, previous, page, remaining, checkpoint } = await this.snapshot(userId, selection);
    const items = await Promise.all(page.map((item) => this.display(a, item, now)));
    if (previous !== null || page.length) await this.assertCurrent(a, scope);
    return {
      items,
      remaining,
      checkpoint,
      lastVisitAt: previous === null ? null : iso(previous),
      asOf: iso(now),
    };
  }

  async acknowledge(userId: string, request: Partial<Scope> & { checkpoint: string }) {
    const { a, scope, previous, rows, checkpoint } = await this.snapshot(userId, request);
    if (!checkpoint || request.checkpoint !== checkpoint) throw stale();
    await this.assertCurrent(a, scope);
    if (!(await this.db.review.acknowledge(a, scope, previous, rows, this.clock()))) throw stale();
    await this.db.changed?.(userId, 'review');
    return { reviewed: rows.length };
  }

  async quiet(userId: string, request: QuietRequest) {
    const a = await this.db.account(userId);
    const scope = destination(request);
    const settings = { ...a.settings, ...(await this.sources.channels(userId)) };
    const entries = (await this.permitted(a, scope)) ? await this.current(a, scope, this.clock()) : [];
    const now = this.clock();
    const log = await this.db.review.usage(
      userId,
      localTime(now, settings.timeZone).date,
      now,
      entries.map((e) => e.row.id),
    );
    const allowed = new Set(
      prioritize(entries, a, now, this.config.personalizationEnabled).map(({ row }) => row.id),
    );
    const hold =
      this.config.enabled && !this.config.shadow && !scope.projectId && !scope.assistantId
        ? await interruptionHold(this.sources, a, now)
        : undefined;
    const reviewed = entries.map((entry) => ({
      ...entry,
      reviewed: !!a.continuity?.smartCatchUp && entry.row.reviewedDigest === entry.row.digest,
    }));
    const run = (p: Preferences) => explain(this.config, p, scope, reviewed, allowed, log, now, hold);
    if (entries.length) await this.assertCurrent(a, scope);
    else if ((await this.db.account(userId)).revision !== a.revision) throw stale();
    return {
      asOf: iso(now),
      ...run(settings),
      preview: request.preview ? run({ ...settings, ...request.preview }) : null,
    };
  }
}
