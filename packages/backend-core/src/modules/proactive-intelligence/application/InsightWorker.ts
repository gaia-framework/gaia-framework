import { interruptionHold } from './Availability.js';
import type { MetricAttributes, MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';
import { allowsNotification } from '../domain/Interruption.js';
import { randomUUID } from 'node:crypto';
import { canInterrupt, visible } from '../domain/CategoryPolicy.js';
import type { Account, Repository, Sources, SourceDiagnostic } from './Ports.js';
import { isBriefingSlot, localTime, quiet } from '../domain/Timing.js';
import {
  modelBudget,
  personal,
  sameDestination,
  type Scope,
  type InsightSettings,
} from '../domain/Insight.js';
import { collect, reference, prioritize, digest, hash, match, type Match } from './Selection.js';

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
      const a = await this.db.account(userId);
      this.measure('insights_queue_lag_ms', Math.max(0, started - a.due));
      if (!this.shouldScan(a)) return;
      const diagnostics: SourceDiagnostic[] = [];
      for (const s of await this.sources.destinations(a)) {
        if (signal?.aborted) return;
        try {
          if (!(await this.evaluate(a, s, token, diagnostics, signal))) return;
        } catch {
          failed = true;
        }
      }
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
    signal?: AbortSignal,
  ) {
    const candidates = await collect(this.sources, a, s, this.clock(), this.config, (event) =>
      diagnostics.push(event),
    );
    const live = candidates.filter((c) => visible(this.config, c.kind));
    this.countCandidates(
      live.length,
      candidates.length - live.length,
      this.config.shadow || !!a.settings.shadow,
    );
    const entries = live.map((c) => reference(a, c, this.clock()));
    const inputs = new Map(live.map((c) => [hash(c), c]));
    const account =
      this.config.shadow || this.config.personalizationEnabled === false
        ? { ...a, settings: { ...a.settings, personalize: false } }
        : a;
    if (!(await this.db.sync(account, s, entries, this.clock(), token, inputs))) return false;
    if (this.config.shadow || a.settings.shadow || !entries.length || signal?.aborted) return true;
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
    if (sameDestination(s, personal)) await this.deliver(a, eligible);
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

  private async choose(a: Account, choices: Match[], date: string) {
    const { model } = this.config;
    const dailyModelLimit = modelBudget(a.settings, this.config.dailyModelLimit);
    // A model may break ties within the highest urgency tier only.
    const urgent = choices.filter(({ candidate }) => candidate.urgent);
    const top = (urgent.length ? urgent : choices).slice(0, 8);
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

  private async deliver(a: Account, eligible: Match[]) {
    const { settings: p, userId } = a,
      now = this.clock();
    const limit = Math.min(p.dailyLimit, this.config.dailyNotificationLimit);
    if (this.config.deliveryEnabled === false || this.config.notificationsEnabled === false) return;
    if (!limit || quiet(p, now)) return;
    const briefing = isBriefingSlot(p, now);
    const options = eligible.filter(
      ({ row, candidate: c }) =>
        !row.seen &&
        !row.notified &&
        (!a.continuity?.smartCatchUp || row.reviewedDigest !== row.digest) &&
        canInterrupt(this.config, c.kind) &&
        allowsNotification(c, p, briefing),
    );
    if (!options.length) return;
    const channels = await this.sources.channels(userId);
    if (!channels.push && !channels.toast) return;
    if (await interruptionHold(this.sources, a, now)) return;
    const { date } = localTime(now, p.timeZone);
    const selected = await this.choose(a, options, date);
    await this.dispatch(a, selected, options, briefing, date, limit);
  }

  private async canDispatch(account: Account) {
    const access = await this.sources.channels(account.userId);
    if (!access.push && !access.toast) return false;
    return (await this.db.account(account.userId)).revision === account.revision;
  }

  private async canPush(a: Account, item: Match, briefing: boolean) {
    if (!(await this.sources.channels(a.userId)).push) return false;
    if ((await this.db.account(a.userId)).revision !== a.revision) return false;
    const candidates = await collect(this.sources, a, personal, this.clock(), this.config);
    const rows = await this.db.items(a.userId, personal);
    const now = this.clock();
    if (quiet(a.settings, now) || (briefing && !isBriefingSlot(a.settings, now))) return false;
    if (await interruptionHold(this.sources, a, now)) return false;
    const eligible = prioritize(match(rows, candidates, now), a, now, this.config.personalizationEnabled);
    const current = eligible.some(
      ({ row, candidate }) =>
        !candidate.covered &&
        (!a.continuity?.smartCatchUp || row.reviewedDigest !== row.digest) &&
        row.id === item.row.id &&
        row.revision === item.row.revision &&
        !row.seen &&
        !row.notified,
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
  ) {
    const { settings: p, userId } = a;
    const latest = await collect(this.sources, a, personal, this.clock(), this.config);
    const valid = match(await this.db.items(userId, personal), latest, this.clock());
    const ordered = prioritize(valid, a, this.clock(), this.config.personalizationEnabled);
    const current = ordered.find(
      (x) => x.row.id === selected.row.id && x.row.revision === selected.row.revision,
    );
    if (
      !current ||
      current.candidate.covered ||
      current.row.notified ||
      current.row.seen ||
      quiet(p, this.clock())
    )
      return;
    if (a.continuity?.smartCatchUp && current.row.reviewedDigest === current.row.digest) return;
    const batch = deliveryBatch(ordered, options, current, briefing, !!a.continuity?.smartCatchUp);
    if (briefing && !isBriefingSlot(p, this.clock())) return;
    if (await interruptionHold(this.sources, a, this.clock())) return;
    const delivery = await this.db.delivery(
      a,
      current.row,
      briefing,
      date,
      randomUUID(),
      limit,
      this.clock(),
    );
    if (!delivery) {
      this.count('insights_suppressed_total', 1, { reason: 'budget_or_duplicate' });
      return;
    }
    if (!(await this.canDispatch(a))) return;
    // A worker crash after dispatch reuses the same id through createNotificationOnce.
    await this.sources.notify(userId, delivery, briefing || batch.length > 1 ? null : current.row.id, () =>
      this.canPush(a, current, briefing),
    );
    this.count('insights_dispatch_total', 1, { briefing });
    for (const item of batch) await this.db.notify(item.row, this.clock());
  }
}

// The generic notification opens the briefing. Revalidate all included items
// and never absorb an urgent alert into a routine catch-up.
function deliveryBatch(
  ordered: Match[],
  options: Match[],
  current: Match,
  briefing: boolean,
  smart: boolean,
) {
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
  return [current, ...others.slice(0, 4)];
}
