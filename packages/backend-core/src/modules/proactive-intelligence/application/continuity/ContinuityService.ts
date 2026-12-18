import { nextAction } from './NextAction.js';
import { compareScenario } from './Scenario.js';
import { planningSnapshot } from './PlanningSnapshot.js';
import type { PlanningRequest } from './PlanningContract.js';
import { defaultSchedule } from '../../domain/reliability/WorkSchedule.js';
import { evaluateFeedback } from '../../domain/reliability/Evaluation.js';
import { outlooks, type Outlook } from './Horizon.js';
import { resolveSituations } from './Situations.js';
import { changeLink, situationBoard } from './SituationBoard.js';
import { suggestions } from '../reliability/Suggestions.js';
import type { Repository, Sources, Account } from '../Ports.js';
import { UnappliedSituation } from './UnappliedSituation.js';
import { visible } from '../../domain/CategoryPolicy.js';
import {
  accessible,
  currentGoals,
  currentLink,
  emptyContinuity,
  matchesGoal,
  type ContinuityUpdate,
  type Signal,
} from '../../domain/continuity/Continuity.js';
import { iso, sameDestination, type Scope, type InsightSettings } from '../../domain/Insight.js';
import { destination, match, collect, prioritize } from '../Selection.js';
import { changeChoices } from './Choices.js';
import { checkGoals, progress, investigating } from './GoalProgress.js';
import { catchUpGroups, summarizeFeedback } from './Briefing.js';
import type { Command } from './Contract.js';
import type { SituationRequest } from './Conversation.js';

// Cite only the eligible journal reflections supporting this exact proposal.
// Ranking and journal consent remain independent. Never expose signal IDs here.
export function proposalEvidence(reviewed: Signal[], ids?: string[], explanation?: string) {
  if (!ids?.length) return explanation;
  const eligible = reviewed.filter((signal) => ids.includes(signal.id));
  const summary = summarizeFeedback(eligible);
  if (!summary.length) return explanation;
  return [explanation, 'Adaptive Identity · ' + summary.join(' ')].filter(Boolean).join(' ');
}

const stale = () => new UnappliedSituation(409, 'Settings or the update changed. Reload your goals.');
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
      a.userId !== userId ||
      !this.config.enabled ||
      this.config.shadow ||
      !p.enabled ||
      p.paused ||
      p.shadow ||
      !accessible(p, s) ||
      !(await this.sources.valid(userId, s))
    )
      throw new UnappliedSituation(404, 'Goals unavailable');
    return a;
  }
  async planning(userId: string, scope: Scope, request: PlanningRequest) {
    const account = await this.account(userId, scope);
    if (request.revision !== undefined && account.revision !== request.revision) throw stale();
    const snapshot = await planningSnapshot(this.db, this.sources, this.config, account, scope, request, this.clock());
    const result = 'scenario' in request
      ? compareScenario(snapshot, request.goalId, request.scenario)
      : nextAction(snapshot, request);
    if ((await this.account(userId, scope)).revision !== account.revision) throw stale();
    return result;
  }

  async update(userId: string, cmd: Command) {
    const s = destination(cmd);
    const a = await this.account(userId, s);
    if (a.revision !== cmd.revision) throw stale();
    const change =
      cmd.action === 'situation_link'
        ? changeLink(a.continuity, s, cmd, await this.liveItems(a, s), this.clock(), investigating(a))
        : changeChoices(a, s, cmd, this.config, this.clock());
    await this.save(a, change, cmd.action === 'settings' ? cmd.timeZone : undefined);
    return this.read(userId, s);
  }
  private async save(a: Account, change: ContinuityUpdate, timeZone = a.settings.timeZone) {
    // The zone and workweek must share one revision and one zone-history update.
    const settings = { ...a.settings, timeZone, revision: a.revision + 1 };
    if (!(await this.db.save(a, settings, this.clock(), undefined, change))) throw stale();
    await this.db.changed?.(a.userId, 'preferences');
  }
  async linkSituation(userId: string, s: Scope, request: SituationRequest, recheck?: () => Promise<void>) {
    const a = await this.account(userId, s);
    if (a.revision !== request.revision) throw stale();
    const matches = await this.liveItems(a, s);
    const now = this.clock();
    const live = prioritize(matches, a, now, this.config.personalizationEnabled);
    const item = live.find(({ row }) => row.id === request.itemId);
    if (!item || item.row.userId !== userId || !sameDestination(item.row, s))
      throw new UnappliedSituation(409, 'The situation or source is no longer available.');
    const { id, revision, digest } = item.row;
    if (revision !== request.itemRevision)
      throw new UnappliedSituation(409, 'The update changed. Review it again.');

    // Compose both edits in memory. No unlinked goal survives a rejected or stale approval.
    const { continuity, goal } = this.selectGoal(a, s, request, now);
    const change = changeLink(
      continuity,
      s,
      {
        action: 'situation_link',
        revision: a.revision,
        id: goal.id,
        itemId: id,
        decision: 'confirm',
        itemRevision: revision,
        relation: request.relation,
      },
      matches,
      now,
      investigating(a),
    );
    await recheck?.();
    if ((await this.account(userId, s)).revision !== a.revision) throw stale();
    await this.save(a, { ...change, expectedItem: { ...destination(s), id, revision, digest } });
    return { goalId: goal.id, title: goal.title, linked: true, revision: a.revision + 1 };
  }
  private selectGoal(a: Account, s: Scope, request: SituationRequest, now: number) {
    if ('goalId' in request) {
      const goal = currentGoals(a.continuity, s).find((g) => g.id === request.goalId && g.state === 'active');
      if (!goal) throw new UnappliedSituation(409, 'The situation is no longer available.');
      return { continuity: a.continuity, goal };
    }
    const { next } = changeChoices(
      a,
      s,
      {
        action: 'save_goal',
        revision: a.revision,
        title: request.title,
        state: 'active',
        steps: [{ label: request.step, done: false }],
      },
      this.config,
      now,
    );
    const goal = next.goals.at(-1);
    if (!goal) throw stale();
    return { continuity: next, goal };
  }
  private async liveItems(a: Account, s: Scope) {
    const now = this.clock();
    const candidates = await collect(this.sources, a, s, now, this.config);
    return match(
      await this.db.items(a.userId, s),
      candidates.filter((c) => visible(this.config, c.kind)),
      now,
    );
  }
  private async feedback(a: Account, s: Scope, now: number) {
    const c = a.continuity;
    // Outcome signals can outlive an item but never the owner's access to
    // the source or the destination to which the feedback was given.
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
      personalize &&
      (c?.rememberFeedback || a.settings.reliability?.learnOutcomes || a.settings.reliability?.learnBehavior)
        ? rows
            .filter(
              (x) =>
                x.ranked &&
                (x.reason.startsWith('outcome_')
                  ? a.settings.reliability?.learnOutcomes
                  : x.reason.startsWith('behavior_')
                    ? a.settings.reliability?.learnBehavior
                    : c?.rememberFeedback),
            )
            .map((x) => ({
              id: x.id,
              kind: x.kind,
              reason: x.reason.replace(/^outcome_/, ''),
              expiresAt: iso(x.expires),
            }))
        : [];
    const authorized = new Set(signals.map((s) => s.id));
    const evaluation =
      personalize && a.settings.reliability?.learnOutcomes
        ? evaluateFeedback(
            rows.filter((s) => authorized.has(s.id)),
            now,
          )
        : undefined;
    const reviewed = rows.filter((r) => r.journal && r.reviewedAt && r.source === 'learned');
    if (
      !personalize ||
      !c?.reviewBehavior ||
      !a.settings.reflectOnFeedback ||
      reviewed.length < 2 ||
      !this.sources.reviewSources
    )
      return { signals, evaluation, reviewed: [] };
    const allowed = new Set(
      await this.sources.reviewSources(
        a,
        s,
        reviewed.map((r) => r.id),
      ),
    );
    return { signals, evaluation, reviewed: reviewed.filter((r) => allowed.has(r.id)) };
  }
  async read(userId: string, selection: Partial<Scope>) {
    const s = destination(selection);
    const a = await this.account(userId, s);
    const c = a.continuity ?? emptyContinuity();
    const now = this.clock();
    const scopeGoals = currentGoals(c, s);
    const automaticLinks = investigating(a);
    const enabled =
      automaticLinks && visible(this.config, 'dependency') && a.settings.categories.includes('dependency');
    const checks = enabled ? await checkGoals(a, s, this.sources) : new Map();
    // Without source grants, the owner can still plan their own manual
    // milestones. Keep the worker idle and never consult connected services.
    const plans =
      !a.settings.sources.length && a.settings.reliability?.planning
        ? await outlooks(
            a,
            s,
            scopeGoals.filter((g) => g.state === 'active'),
            [],
            new Map(),
            false,
            {},
            now,
          )
        : new Map<string, Outlook>();
    const candidates =
      c.smartCatchUp || scopeGoals.length
        ? await collect(this.sources, a, s, now, this.config, undefined, checks, { db: this.db, plans })
        : [];
    const items = match(
      await this.db.items(userId, s),
      candidates.filter((x) => visible(this.config, x.kind)),
      now,
    );
    const live = prioritize(items, a, now, this.config.personalizationEnabled);
    const resolved = resolveSituations(items, scopeGoals, automaticLinks);
    const goals = scopeGoals.map((g) => ({
      id: g.id,
      title: g.title,
      state: g.state,
      targetAt: g.targetAt,
      steps: progress(g, checks, enabled).map((step, i) => ({ ...step, minutes: g.steps[i].minutes })),
      matches: live
        .filter((x) => {
          const link = g.links?.find((l) => l.fingerprint === x.row.fingerprint);
          return link
            ? currentLink(link, x.row.digest)
            : resolved.get(x)?.id === g.id || matchesGoal(g, x.candidate);
        })
        .map((x) => x.row.id),
    }));
    const groups = c.smartCatchUp ? catchUpGroups(live, scopeGoals, automaticLinks ? checks : undefined) : [];
    const { signals, reviewed, evaluation } = await this.feedback(a, s, now);
    const options = suggestions(a, s, this.config, now);
    // Notification preferences can be managed independently of Insights.
    // If their current value is unavailable, withhold just the channel advice.
    const permitted = options.some((o) => o.channel === 'push')
      ? await this.sources.channels(userId).catch(() => undefined)
      : undefined;
    if ((await this.account(userId, s)).revision !== a.revision) throw stale();
    return {
      revision: a.revision,
      goals,
      ...(a.settings.reliability?.planning && { contextualPlanning: true }),
      investigationLimit: c.investigationLimit ?? 6,
      timeZone: a.settings.timeZone,
      workSchedule: c.workSchedule ?? defaultSchedule(),
      situations: scopeGoals.map((g) => ({
        ...situationBoard(g, items, checks, enabled, resolved),
        outlook: plans.get(g.id),
      })),
      // Keep the owner's choice visible so they can turn it off while the server
      // is paused. The status endpoint reports current playback availability.
      spokenBriefings: !!c.spokenBriefings && a.settings.voice,
      briefingLength: c.briefingLength ?? 'brief',
      evaluation,
      groups,
      signals,
      reflections: summarizeFeedback(reviewed),
      suggestions: options
        .filter((o) => o.channel !== 'push' || permitted?.push === false)
        .map(({ id, text, undo, effect, question, evidence, supportIds }) => ({
          evidence: proposalEvidence(reviewed, supportIds, evidence),
          id,
          text,
          undo,
          ...(effect && { effect }),
          ...(question && { question }),
        })),
      smartCatchUp: c.smartCatchUp,
      rememberFeedback: c.rememberFeedback && this.config.personalizationEnabled !== false,
      backgroundInvestigations: c.backgroundInvestigations,
      reviewBehavior: c.reviewBehavior && this.config.personalizationEnabled !== false,
    };
  }
}
