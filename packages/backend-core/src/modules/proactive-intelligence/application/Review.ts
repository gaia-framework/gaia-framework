import { projectAllowed } from '../domain/reliability/Policy.js';
import { interruptionHold } from './Availability.js';
import { AppError } from '../../../shared/types/errorTypes.js';
import {
  iso,
  sameDestination,
  type InsightSettings,
  type Preferences,
  type Scope,
} from '../domain/Insight.js';
import type { Account, Item, Repository, Sources } from './Ports.js';
import { digest, destination, prioritize, type Match } from './Selection.js';
import { isBriefingSlot, localTime } from '../domain/Timing.js';
import { explain, holdForBriefing, type Interruptions } from '../domain/Interruption.js';
import { emptyCapacity, forecast, includeCapacity, predictive } from '../domain/reliability/Forecast.js';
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
    private readonly display: (
      a: Account,
      m: Match,
      now: number,
    ) => Promise<{ id: string; title: string; why: string }>,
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

  private async sharedDemand(a: Account, scope: Scope, now: number) {
    const total = emptyCapacity();
    for (const other of await this.sources.destinations(a)) {
      if (sameDestination(scope, other) || !projectAllowed(a.settings, other)) continue;
      // Only recheck explicitly enabled destinations with an indexed deadline.
      // Never include their titles, individual times or identifiers in the response.
      try {
        const rows = await this.db.items(a.userId, other);
        if (!rows.some((r) => r.alert?.deadline && r.expires > now && !r.alert.acknowledged)) continue;
        const entries = await this.current(a, other, now);
        const live = prioritize(entries, a, now, this.config.personalizationEnabled);
        const next = forecast(
          this.config,
          a.settings,
          live,
          entries.map((entry) => entry.candidate),
          now,
          a.continuity?.smartCatchUp,
        );
        includeCapacity(total, next.capacity);
      } catch {
        // As in the worker, an unavailable source cannot reserve speculative capacity.
        continue;
      }
    }
    return total;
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
    const live = prioritize(entries, a, now, this.config.personalizationEnabled);
    const allowed = new Set(live.map(({ row }) => row.id));
    const hold =
      this.config.enabled && !this.config.shadow && projectAllowed(settings, scope)
        ? await interruptionHold(this.sources, a, now)
        : undefined;
    const preview = request.preview ? { ...settings, ...request.preview } : undefined;
    const relevant = predictive(this.config, settings) ? settings : preview;
    const outside =
      relevant &&
      entries.length &&
      projectAllowed(settings, scope) &&
      predictive(this.config, relevant) &&
      relevant.reliability?.alertProjects.length
        ? await this.sharedDemand({ ...a, settings: relevant }, scope, now)
        : emptyCapacity();
    const run = (p: Preferences) => {
      const projection = forecast(
        this.config,
        p,
        live,
        entries.map((entry) => entry.candidate),
        now,
        a.continuity?.smartCatchUp,
      );
      if (predictive(this.config, p)) includeCapacity(projection.capacity, outside);
      const slot = isBriefingSlot(p, now);
      const reviewed = entries.map((entry) => {
        const plannedStart = projection.starts.get(entry.row.id);
        return {
          ...entry,
          plannedStart,
          waitForBriefing: holdForBriefing(this.config, p, a.continuity, entry, slot, plannedStart),
          reviewed: !!a.continuity?.smartCatchUp && entry.row.reviewedDigest === entry.row.digest,
        };
      });
      return explain(
        this.config,
        p,
        scope,
        reviewed,
        allowed,
        { ...log, forecast: projection.capacity },
        now,
        hold,
      );
    };
    if (entries.length) await this.assertCurrent(a, scope);
    else if ((await this.db.account(userId)).revision !== a.revision) throw stale();
    return {
      asOf: iso(now),
      ...run(settings),
      preview: preview ? run(preview) : null,
    };
  }
}
