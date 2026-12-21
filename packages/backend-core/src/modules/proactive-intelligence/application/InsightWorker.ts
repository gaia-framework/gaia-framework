import { observeBriefings } from './mail/MailBriefings.js';
import { mailPoll } from './mail/MailPoll.js';
import { observeMail } from './mail/MailFollowUps.js';
import { interruptionHold } from './Availability.js';
import type { MetricAttributes, MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';
import { available, dispatchPlan, reasonToHold, type PushStage } from './reliability/Alerts.js';
import { priority, pressing, projectAllowed } from '../domain/reliability/Policy.js';
import { priorityRank } from '../domain/reliability/Ranking.js';
import {
  emptyCapacity,
  forecast,
  includeCapacity,
  routineAllowance,
  type Capacity,
} from '../domain/reliability/Forecast.js';
import { situationBatch } from './continuity/Situations.js';
import { investigating } from './continuity/GoalProgress.js';
import { activeRelease, currentGoals } from '../domain/continuity/Continuity.js';
import { holdForBriefing } from '../domain/Interruption.js';
import { scheduleApproved } from './reliability/Reminders.js';
import { randomUUID } from 'node:crypto';
import { canInterrupt, visible } from '../domain/CategoryPolicy.js';
import type { Account, Repository, Sources, SourceDiagnostic } from './Ports.js';
import { isBriefingSlot, localTime } from '../domain/Timing.js';
import {
  modelBudget,
  sameDestination,
  type Scope,
  type InsightSettings,
  type Candidate,
} from '../domain/Insight.js';
import { collect, reference, prioritize, digest, hash, match, type Match } from './Selection.js';

// Only ordering metadata crosses destination boundaries. Evidence, model inputs,
// muted categories and grouped notifications stay inside the scoped operation.
interface AlertOffer {
  rank: number;
  deadline: number;
  send: () => Promise<void>;
}
interface PendingAlerts {
  offers: AlertOffer[];
  capacity: Capacity;
}

async function sendInOrder(offers: AlertOffer[], signal?: AbortSignal) {
  offers.sort((a, b) => b.rank - a.rank || a.deadline - b.deadline);
  let success = true;
  for (const offer of offers) {
    if (signal?.aborted) break;
    try {
      await offer.send();
    } catch {
      success = false;
    }
  }
  return success;
}

export class InsightWorker {
  constructor(
    private readonly db: Repository,
    private readonly sources: Sources,
    readonly config: InsightSettings,
    private readonly clock = Date.now,
    private readonly metrics?: Pick<MetricsService, 'incrementCounter' | 'recordHistogram'>,
  ) {}

  private count(name: string, value: number, labels: MetricAttributes) {
    this.metrics?.incrementCounter(name, value, labels);
  }

  private measure(name: string, value: number) {
    this.metrics?.recordHistogram(name, value);
  }

  async sweep(signal?: AbortSignal) {
    if (!this.config.enabled || signal?.aborted) return;
    const now = this.clock();
    await this.db.heartbeat(now);
    // Drain a burst without waiting one timer interval per page. Use the same
    // cutoff throughout so new work cannot starve cleanup or the next sweep.
    for (let page = 0; page < 8 && !signal?.aborted; page++) {
      const due = await this.db.due(now);
      this.measure('insights_due_batch_size', due.length);
      if (!due.length) break;
      await this.processBatch(due, signal);
      if (this.clock() - now >= 5000) break;
    }
    await this.db.cleanup(now);
    this.measure('insights_sweep_ms', Math.max(0, this.clock() - now));
  }

  private async processBatch(due: string[], signal?: AbortSignal) {
    // Keep a slow provider from blocking unrelated owners. All worker slots
    // drain before the host can start a second sweep or shut down.
    const accounts = due.values();
    const drain = async () => {
      for (const userId of accounts) {
        if (signal?.aborted) return;
        await this.process(userId, signal);
      }
    };
    const slots = Array.from({ length: Math.min(3, due.length) }, drain);
    const results = await Promise.allSettled(slots);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private async process(userId: string, signal?: AbortSignal) {
    const token = randomUUID(),
      started = this.clock();
    if (!(await this.db.claim(userId, token, started))) return;
    let failed = false;
    try {
      const current = await this.db.account(userId);
      this.measure('insights_queue_lag_ms', Math.max(0, started - current.due));
      if (!this.shouldScan(current)) return;
      const poll = mailPoll(this.db, current, token, this.config, this.clock, signal);
      const watched = await observeMail(current, this.sources, this.config, started, poll);
      const a = await observeBriefings(watched, this.sources, this.config, started, poll);
      const diagnostics: SourceDiagnostic[] = [];
      const destinations = await this.sources.destinations(a);
      // Defer only when destinations compete for the same interruption allowance.
      const shared = destinations.filter((s) => projectAllowed(a.settings, s)).length > 1;
      const pending: PendingAlerts | undefined = shared
        ? { offers: [], capacity: emptyCapacity() }
        : undefined;
      for (const s of destinations) {
        if (signal?.aborted) return;
        try {
          if (!(await this.evaluate(a, s, token, diagnostics, pending, signal))) return;
        } catch {
          failed = true;
        }
      }
      if (pending && !(await sendInOrder(pending.offers, signal))) failed = true;
      if (signal?.aborted) return;
      await this.db.operations?.record(a, token, diagnostics, this.clock(), !failed);
    } catch {
      failed = true;
    } finally {
      await this.db.release(userId, token, this.clock() + this.config.reconcileIntervalMs, started, failed);
      this.count('insights_sweep_accounts_total', 1, {
        result: failed ? 'failed' : 'processed',
      });
    }
  }

  private shouldScan(a: Account) {
    return a.settings.enabled && !a.settings.paused && a.settings.sources.length > 0;
  }

  private async evaluate(
    a: Account,
    s: Scope,
    token: string,
    diagnostics: SourceDiagnostic[],
    pending?: PendingAlerts,
    signal?: AbortSignal,
  ) {
    const candidates = await collect(
      this.sources,
      a,
      s,
      this.clock(),
      this.config,
      (event) => diagnostics.push(event),
      undefined,
      { db: this.db },
    );
    const live = candidates.filter((c) => visible(this.config, c.kind));
    const shadow = this.config.shadow || !!a.settings.shadow;
    this.countCandidates(live.length, candidates.length - live.length, shadow);
    const entries = live.map((c) => reference(a, c, this.clock()));
    const inputs = new Map(live.map((c) => [hash(c), c]));
    const account =
      shadow || this.config.personalizationEnabled === false
        ? { ...a, settings: { ...a.settings, shadow, personalize: false } }
        : a;
    if (!(await this.db.sync(account, s, entries, this.clock(), token, inputs))) return false;
    if (shadow || !entries.length || signal?.aborted) return true;
    const eligible = prioritize(
      match(
        await this.db.items(a.userId, s),
        live.filter((c) => !c.historical),
        this.clock(),
      ),
      a,
      this.clock(),
      this.config.personalizationEnabled,
    );
    if (this.config.actionsEnabled && a.settings.reliability?.autoReminders)
      await scheduleApproved(a, eligible, this.db, this.sources, this.config, this.clock);
    if (projectAllowed(a.settings, s)) {
      const offers = await this.alerts(a, eligible, live, pending?.capacity ?? emptyCapacity());
      if (pending) pending.offers.push(...offers);
      else {
        for (const offer of offers) await offer.send();
      }
    }
    if (this.config.actionsEnabled && this.sources.initiative) {
      for (const { row, candidate } of eligible) {
        if (signal?.aborted) return false;
        await this.sources.initiative.applyStanding(a, candidate, row, this.clock());
      }
    }
    return true;
  }

  private countCandidates(live: number, withheld: number, shadow: boolean) {
    this.count('insights_candidates_total', live, { shadow });
    if (withheld) this.count('insights_candidates_total', withheld, { shadow: true });
  }

  private async chooseRoutine(a: Account, choices: Match[], date: string) {
    const { model } = this.config;
    const dailyModelLimit = modelBudget(a.settings, this.config.dailyModelLimit);
    // Accepted preferences outlive the rating samples that prompted them.
    const overrides = [
      ...(a.continuity?.tuning ?? []),
      ...(a.continuity?.contextual ?? []).filter((t) => activeRelease(a.continuity, t)),
    ];
    // Urgent and critical alerts are already handled without model ranking.
    if (
      (a.settings.personalize &&
        a.signals?.some(
          (s) =>
            s.ranked &&
            s.expires > this.clock() &&
            choices.some(
              ({ candidate }) =>
                sameDestination(s, candidate) &&
                s.kind === candidate.kind &&
                s.source === candidate.evidence[0]?.source,
            ),
        )) ||
      (a.settings.personalize &&
        overrides.some((t) =>
          choices.some(({ candidate }) => sameDestination(t, candidate) && t.kind === candidate.kind),
        )) ||
      a.settings.reliability?.priorities.length ||
      choices.some((m) => m.candidate.evidence.some((e) => e.label === 'Stated priority'))
    )
      return choices[0];
    const top = choices.slice(0, 8);
    if (
      !dailyModelLimit ||
      this.config.personalizationEnabled === false ||
      !a.settings.model ||
      !model ||
      top.length < 2
    )
      return top[0];
    const key = 'rank:' + digest([date, top.map((x) => x.row.digest)]);
    if (
      !(await this.db.reserve(
        a.userId,
        a.revision,
        key,
        'model:' + date,
        dailyModelLimit,
        this.clock(),
        60000,
      ))
    )
      return top[0];
    try {
      this.count('insights_model_requests_total', 1, { purpose: 'rank' });
      const order = await this.sources.rank(
        a.userId,
        top.map((x) => x.candidate),
        model,
      );
      return top[order[0]] ?? top[0];
    } catch {
      return top[0];
    }
  }

  private async alerts(
    a: Account,
    eligible: Match[],
    live: Candidate[],
    capacity: Capacity,
  ): Promise<AlertOffer[]> {
    const { settings: p } = a,
      now = this.clock();
    const limit = Math.min(p.dailyLimit, this.config.dailyNotificationLimit);
    if (this.config.deliveryEnabled === false || this.config.notificationsEnabled === false) return [];
    if (!limit) return [];
    const slot = isBriefingSlot(p, now);
    const projected = forecast(this.config, p, eligible, live, now, a.continuity?.smartCatchUp);
    includeCapacity(capacity, projected.capacity);
    const candidates = eligible.filter((m) => {
      const start = projected.starts.get(m.row.id);
      return (
        canInterrupt(this.config, m.candidate.kind) &&
        available(a, m, now, slot, start) &&
        !holdForBriefing(this.config, p, a.continuity, m, slot, start)
      );
    });
    if (!candidates.length || !(await this.canDispatch(a))) return [];
    const hold = await interruptionHold(this.sources, a, now);
    const options = candidates.filter((m) => !reasonToHold(a, m, now, hold));
    if (!options.length) return [];
    const urgent = options.filter((m) => pressing(priority(p, m.candidate, m.row.alert)));
    const date = () => localTime(this.clock(), p.timeZone).date;
    if (urgent.length) {
      const multiple = p.reliability?.bypassCooldown && p.level !== 'minimal';
      return urgent.slice(0, multiple ? limit : 1).map((item) => {
        const critical = priority(p, item.candidate, item.row.alert) === 'critical';
        const briefing = !multiple && slot && (!critical || p.level === 'minimal');
        return {
          rank: priorityRank(p, item.candidate, item.row.alert, false),
          deadline: item.candidate.urgent ? item.row.expires : 0,
          send: () => this.dispatch(a, item, [item], briefing, date(), limit),
        };
      });
    }
    const opening = options
      .filter((item) => projected.starts.has(item.row.id))
      .sort((x, y) => x.row.expires - y.row.expires)[0];
    if (opening) {
      // The last uninterrupted start gets a single advisory. It is not an
      // urgent alert and cannot use reserved priority slots or skip cooldowns.
      return [
        {
          rank: 200,
          deadline: opening.row.expires,
          send: () => this.dispatch(a, opening, [opening], false, date(), limit),
        },
      ];
    }
    return [
      {
        // Account-wide priorities break ties between ordinary destinations.
        // Learned signals belong to their own destination.
        rank: priorityRank(p, options[0].candidate, options[0].row.alert, false),
        deadline: 0,
        send: async () => {
          // Other destinations may have added demand since this offer was prepared.
          const budget = routineAllowance(limit, capacity, this.clock(), p.reliability?.reserve);
          if (!budget.limit || !budget.routineLimit) return;
          const today = date();
          const selected = await this.chooseRoutine(a, options, today);
          await this.dispatch(a, selected, options, slot, today, limit, capacity);
        },
      },
    ];
  }

  private async canDispatch(account: Account) {
    const access = await this.sources.channels(account.userId);
    if (!access.push && !access.toast) return false;
    return (await this.db.account(account.userId)).revision === account.revision;
  }

  private async canPush(a: Account, item: Match, briefing: boolean) {
    if (!(await this.sources.channels(a.userId)).push) return false;
    if ((await this.db.account(a.userId)).revision !== a.revision) return false;
    const scope = { projectId: item.row.projectId, assistantId: item.row.assistantId };
    const candidates = await collect(
      this.sources,
      a,
      scope,
      this.clock(),
      this.config,
      undefined,
      undefined,
      { db: this.db },
    );
    const rows = await this.db.items(a.userId, scope);
    const now = this.clock();
    if (briefing && !isBriefingSlot(a.settings, now)) return false;
    const hold = await interruptionHold(this.sources, a, now);
    const eligible = prioritize(match(rows, candidates, now), a, now, this.config.personalizationEnabled);
    const { starts } = forecast(
      this.config,
      a.settings,
      eligible,
      candidates,
      now,
      a.continuity?.smartCatchUp,
    );
    const current = eligible.some(
      (m) =>
        m.row.id === item.row.id &&
        m.row.revision === item.row.revision &&
        available(a, m, now, briefing, starts.get(m.row.id)) &&
        !holdForBriefing(this.config, a.settings, a.continuity, m, briefing, starts.get(m.row.id)) &&
        !reasonToHold(a, m, now, hold),
    );
    return current && (await this.db.account(a.userId)).revision === a.revision;
  }

  private async dispatch(
    a: Account,
    selected: Match,
    options: Match[],
    briefing: boolean,
    date: string,
    limit: number,
    routineCapacity?: Capacity,
  ) {
    const { settings: p, userId } = a;
    const scope = { projectId: selected.row.projectId, assistantId: selected.row.assistantId };
    const latest = await collect(this.sources, a, scope, this.clock(), this.config, undefined, undefined, {
      db: this.db,
    });
    const valid = match(await this.db.items(userId, scope), latest, this.clock());
    const ordered = prioritize(valid, a, this.clock(), this.config.personalizationEnabled);
    const current = ordered.find(
      (x) => x.row.id === selected.row.id && x.row.revision === selected.row.revision,
    );
    const projected = forecast(this.config, p, ordered, latest, this.clock(), a.continuity?.smartCatchUp);
    const start = projected.starts.get(selected.row.id);
    if (!current || !available(a, current, this.clock(), briefing, start)) return;
    if (holdForBriefing(this.config, p, a.continuity, current, briefing, start)) return;
    if (briefing && !isBriefingSlot(p, this.clock())) return;
    const hold = await interruptionHold(this.sources, a, this.clock());
    if (reasonToHold(a, current, this.clock(), hold)) return;
    const routine = options.filter(
      (m) => !pressing(priority(p, m.candidate, m.row.alert)) && !reasonToHold(a, m, this.clock(), hold),
    );
    const high = pressing(priority(p, current.candidate, current.row.alert));
    // A generic notification opens Personal. Project alerts use a single opaque
    // card ID so they never expose a project name or consume unrelated updates.
    const project = scope.projectId !== null;
    const batch =
      project || high || start !== undefined
        ? [current]
        : deliveryBatch(
            ordered,
            routine.filter((x) => !projected.starts.has(x.row.id)),
            current,
            briefing,
            a,
          );
    const plan = dispatchPlan(a, current, this.clock(), limit);
    if (routineCapacity && !high) {
      const budget = routineAllowance(limit, routineCapacity, this.clock(), p.reliability?.reserve);
      if (!budget.limit || !budget.routineLimit) return;
      Object.assign(plan, budget);
    }
    const delivery = await this.db.delivery(
      a,
      current.row,
      briefing,
      date,
      randomUUID(),
      limit,
      this.clock(),
      plan,
    );
    if (!delivery) {
      this.count('insights_suppressed_total', 1, { reason: 'budget_or_duplicate' });
      return;
    }
    if (!(await this.canDispatch(a))) return;
    // A worker crash after dispatch reuses the same id through createNotificationOnce.
    const grouped = !project && (briefing || batch.length > 1);
    let push: PushStage | undefined;
    await this.sources.notify(
      userId,
      delivery,
      grouped ? null : current.row.id,
      () => this.canPush(a, current, briefing),
      (status) => {
        if (push !== 'accepted') push = status;
      },
    );
    this.count('insights_dispatch_total', 1, { briefing });
    for (const item of batch)
      await this.db.notify(item.row, this.clock(), {
        id: grouped ? undefined : delivery,
        push,
        urgent: item.candidate.urgent,
        grouped,
      });
    await this.db.changed?.(userId, 'items');
  }
}

// The generic notification opens the briefing. Revalidate all included items
// and never absorb an urgent alert into a routine catch-up.
function deliveryBatch(
  ordered: Match[],
  options: Match[],
  current: Match,
  briefing: boolean,
  account: Account,
) {
  const smart = !!account.continuity?.smartCatchUp;
  if (!briefing && (!smart || current.candidate.urgent)) return [current];
  const allowed = new Map(options.map((x) => [x.row.id, x.row.revision]));
  const others = ordered.filter(
    ({ row, candidate }) =>
      row.id !== current.row.id &&
      allowed.get(row.id) === row.revision &&
      !row.seen &&
      !row.notified &&
      !candidate.covered &&
      (!smart || row.reviewedDigest !== row.digest) &&
      (briefing || !candidate.urgent),
  );
  if (smart && !briefing) {
    const grouped = situationBatch(
      current,
      others,
      currentGoals(account.continuity, current.candidate),
      ordered,
      investigating(account),
    );
    if (grouped) return grouped;
  }
  return [current, ...others.slice(0, 4)];
}
