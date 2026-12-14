import type { Repository, Sources, Account } from '../Ports.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { visible } from '../../domain/CategoryPolicy.js';
import {
  accessible,
  currentGoals,
  emptyContinuity,
  matchesGoal,
} from '../../domain/continuity/Continuity.js';
import { iso, sameDestination, type Scope, type InsightSettings } from '../../domain/Insight.js';
import { destination, match, collect, prioritize } from '../Selection.js';
import { changeChoices } from './Choices.js';
import { checkGoals, progress, investigating } from './GoalProgress.js';
import { catchUpGroups, summarizeFeedback } from './Briefing.js';
import type { Command } from './Contract.js';

const stale = () => new AppError(409, 'Settings changed. Reload your goals.');
export class ContinuityService {
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
  ) {}
  private async account(userId: string, s: Scope) {
    const a = await this.db.account(userId);
    const p = a.settings;
    if (
      !this.config.enabled ||
      this.config.shadow ||
      !p.enabled ||
      p.paused ||
      p.shadow ||
      !accessible(p, s) ||
      !(await this.sources.valid(userId, s))
    )
      throw new AppError(404, 'Goals unavailable');
    return a;
  }
  async update(userId: string, cmd: Command) {
    const s = destination(cmd);
    const a = await this.account(userId, s);
    if (a.revision !== cmd.revision) throw stale();
    const change = changeChoices(a, s, cmd, this.config, this.clock());
    if (
      !(await this.db.save(a, { ...a.settings, revision: a.revision + 1 }, this.clock(), undefined, change))
    )
      throw stale();
    await this.db.changed?.(userId, 'preferences');
    return this.read(userId, s);
  }
  private async feedback(a: Account, s: Scope, now: number) {
    const c = a.continuity;
    const rows =
      a.signals?.filter(
        (x) =>
          sameDestination(x, s) &&
          x.expires > now &&
          x.at <= now &&
          a.settings.sources.includes(x.source) &&
          a.settings.categories.includes(x.kind) &&
          visible(this.config, x.kind),
      ) ?? [];
    const personalize = this.config.personalizationEnabled !== false && a.settings.personalize;
    const signals =
      personalize && c?.rememberFeedback
        ? rows
            .filter((x) => x.ranked)
            .map((x) => ({ id: x.id, kind: x.kind, reason: x.reason, expiresAt: iso(x.expires) }))
        : [];
    const reviewed = rows.filter((r) => r.journal && r.reviewedAt && r.source === 'learned');
    if (
      !personalize ||
      !c?.reviewBehavior ||
      !a.settings.reflectOnFeedback ||
      reviewed.length < 2 ||
      !this.sources.reviewSources
    )
      return { signals, reflections: [] };
    const allowed = new Set(
      await this.sources.reviewSources(
        a,
        s,
        reviewed.map((r) => r.id),
      ),
    );
    return { signals, reflections: summarizeFeedback(reviewed.filter((r) => allowed.has(r.id))) };
  }
  async read(userId: string, selection: Partial<Scope>) {
    const s = destination(selection);
    const a = await this.account(userId, s);
    const c = a.continuity ?? emptyContinuity();
    const now = this.clock();
    const scopeGoals = currentGoals(c, s);
    const enabled =
      investigating(a) && visible(this.config, 'dependency') && a.settings.categories.includes('dependency');
    const checks = enabled ? await checkGoals(a, s, this.sources) : new Map();
    const candidates =
      c.smartCatchUp || scopeGoals.length
        ? await collect(this.sources, a, s, now, this.config, undefined, checks)
        : [];
    const items = match(
      await this.db.items(userId, s),
      candidates.filter((x) => visible(this.config, x.kind)),
      now,
    );
    const live = prioritize(items, a, now, this.config.personalizationEnabled);
    const goals = scopeGoals.map((g) => ({
      id: g.id,
      title: g.title,
      state: g.state,
      steps: progress(g, checks, enabled),
      matches: live.filter((x) => matchesGoal(g, x.candidate)).map((x) => x.row.id),
    }));
    const groups = c.smartCatchUp ? catchUpGroups(live, scopeGoals) : [];
    const feedback = await this.feedback(a, s, now);
    if ((await this.account(userId, s)).revision !== a.revision) throw stale();
    return {
      revision: a.revision,
      goals,
      groups,
      ...feedback,
      smartCatchUp: c.smartCatchUp,
      rememberFeedback: c.rememberFeedback && this.config.personalizationEnabled !== false,
      backgroundInvestigations: c.backgroundInvestigations,
      reviewBehavior: c.reviewBehavior && this.config.personalizationEnabled !== false,
    };
  }
}
