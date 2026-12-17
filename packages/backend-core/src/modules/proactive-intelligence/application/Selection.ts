import { outlooks, planInsight, type Outlook } from './continuity/Horizon.js';
import { planDeadlines } from '../domain/reliability/Planning.js';
import { priorityRank, feedbackScore } from '../domain/reliability/Ranking.js';
import { createHash, randomUUID } from 'node:crypto';
import { checkGoals, goalCandidates, investigating } from './continuity/GoalProgress.js';
import { investigation } from './continuity/Briefing.js';
import { visible } from '../domain/CategoryPolicy.js';
import type { Checks } from '../domain/continuity/Tracking.js';
import { currentGoals, currentLink } from '../domain/continuity/Continuity.js';
import type { Account, Item, Sources, SourceDiagnostic, Repository } from './Ports.js';
import {
  iso,
  sameDestination,
  type Scope,
  type Insight,
  type Candidate,
  type Feedback,
  type InsightSettings,
} from '../domain/Insight.js';

export const destination = ({ projectId, assistantId }: Partial<Scope>): Scope => ({
  projectId: projectId ?? null,
  assistantId: assistantId ?? null,
});
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const historyId = (c: Candidate) =>
  digest([destination(c), c.key.replace(/^history:/, ''), c.summary, c.evidence]);

function approvedImport(a: Account, c: Candidate, now: number) {
  if (c.kind !== 'commitment' || !c.key.startsWith('history:') || c.evidence.length !== 1) return false;
  const id = historyId(c);
  return (
    a.imports?.some(
      (g) => g.id === id && g.expires > now && g.source === c.evidence[0].source && sameDestination(g, c),
    ) ?? false
  );
}

export const hash = (c: Candidate) =>
  digest([
    c.projectId,
    c.assistantId,
    c.key,
    c.kind,
    c.title,
    c.summary,
    c.classification,
    c.urgent,
    ...(c.confirmedDueAt ? [c.confirmedDueAt] : []),
    c.evidence.map((e) => (e.source.startsWith('calendar:') ? { ...e, observedAt: undefined } : e)),
    c.actions,
  ]);
function fingerprint(a: Account, c: Candidate) {
  return digest([a.userId, c.projectId, c.assistantId, c.kind, c.key]);
}
export function reference(a: Account, c: Candidate, now: number): Item {
  return {
    ...destination(c),
    userId: a.userId,
    fingerprint: fingerprint(a, c),
    digest: hash(c),
    revision: 1,
    id: randomUUID(),
    state: 'active',
    seen: false,
    createdAt: now,
    updatedAt: now,
    snooze: null,
    expires: Date.parse(c.expiresAt),
    response: null,
    notified: null,
  };
}
export const awake = (row: Item, now: number) =>
  row.state === 'active' || (row.state === 'snoozed' && row.snooze !== null && row.snooze <= now);

// Snooze expiry is a clock transition. Every consumer should see it even if
// the persisted row has not changed since the owner chose the snooze.
export function effectiveItem(row: Item, now: number): Item {
  return row.state === 'snoozed' && awake(row, now) ? { ...row, state: 'active', snooze: null } : row;
}

export function present(row: Item, candidate: Candidate, now: number): Insight {
  const {
    key: _key,
    planStart: _planStart,
    originatingCommitment: _origin,
    proposedDeadline: _proposed,
    covered: _covered,
    reservedTask: _reserved,
    meetingEnd: _end,
    effortHistory: _history,
    ...content
  } = candidate;
  return {
    ...content,
    id: row.id,
    read: row.seen,
    revision: row.revision,
    createdAt: iso(row.createdAt),
    state: awake(row, now) ? 'active' : row.state,
    snoozedUntil: row.snooze && row.snooze > now ? iso(row.snooze) : null,
  };
}

export function respond(row: Item, f: Feedback, now: number): Item {
  const next = { ...row, revision: row.revision + 1, seen: true, updatedAt: now };
  if (f.action === 'read') return next;
  next.snooze = null;
  next.response = f.action === 'undo' ? null : f.action;
  switch (f.action) {
    case 'snooze':
      next.snooze = Date.parse(f.until ?? '');
      next.state = 'snoozed';
      next.seen = false;
      break;
    case 'resolve':
      next.state = 'resolved';
      break;
    case 'undo':
      next.state = 'active';
      next.seen = false;
      break;
    default:
      next.state = 'dismissed';
  }
  return next;
}
type PlanningStore = Pick<Repository, 'items' | 'clearedDigests'>;

// Mirror the repository's restoration rules while the next sync is pending.
// Explicit dismissals, resolutions and unexpired snoozes still take priority.
function awaitingSync(stored: Item | undefined, current: Item, candidate: Candidate, now: number) {
  if (!stored) return true;
  if (Number(stored.snooze) > now || stored.state === 'dismissed' || stored.state === 'resolved')
    return false;
  if (stored.state === 'withdrawn' || stored.digest !== current.digest) return true;
  return candidate.key.startsWith('goal:') && stored.expires <= now && current.expires > now;
}

// Forecast the current authorized evidence, even when the worker has not
// published its new digest yet. Only a matching inbox revision is navigable.
async function planningInputs(
  db: PlanningStore,
  account: Account,
  scope: Scope,
  candidates: Candidate[],
  now: number,
) {
  const rows = await db.items(account.userId, scope);
  const inputs = match(rows, candidates, now);
  if (!db.clearedDigests) return inputs;
  const known = new Map(rows.map((row) => [row.fingerprint, row]));
  const pending: Match[] = [];
  for (const candidate of candidates) {
    if (candidate.historical || candidate.covered) continue;
    const current = reference(account, candidate, now);
    const stored = known.get(current.fingerprint);
    if (awaitingSync(stored, current, candidate, now)) {
      pending.push({ row: current, candidate, pendingSync: true });
    }
  }
  if (!pending.length) return inputs;
  const cleared = await db.clearedDigests(
    account.userId,
    pending.map(({ row }) => row.digest),
  );
  return [...inputs, ...pending.filter(({ row }) => !cleared.has(row.digest))];
}

export async function collect(
  sources: Sources,
  a: Account,
  s: Scope,
  now: number,
  config: InsightSettings,
  report?: (event: SourceDiagnostic) => void,
  checked?: Checks,
  context?: {
    db: PlanningStore;
    plans?: Map<string, Outlook>;
    onIncomplete?: () => void;
    snapshot?: (matches: Match[], estimates: Map<string, { minutes: number; samples: number }>) => void;
  },
) {
  const p = a.settings;
  if (!config.enabled || !p.enabled || p.paused || !p.sources.length || !(await sources.valid(a.userId, s)))
    return [];
  const grant = (key: string) => a.grantedAt?.[key] ?? a.since;
  const since = Math.max(a.since, grant('project:' + s.projectId), grant('assistant:' + s.assistantId));
  const account = { ...a, since };
  const estimates = new Map<string, { minutes: number; samples: number }>();
  const candidates = await sources.collect(
    account,
    s,
    now,
    report,
    config.memoryEnabled && visible(config, 'commitment') && p.categories.includes('commitment')
      ? estimates
      : undefined,
    ...(context?.onIncomplete ? [context.onIncomplete] : []),
  );
  const background = !config.shadow && investigating(a);
  const steps =
    background && visible(config, 'dependency') ? (checked ?? (await checkGoals(a, s, sources))) : new Map();
  const goals = goalCandidates(a, s, now, steps);
  const accepted = [...candidates, ...goals]
    .filter(
      (c) =>
        sameDestination(c, s) &&
        p.categories.includes(c.kind) &&
        c.evidence.length &&
        Date.parse(c.expiresAt) > now &&
        Date.parse(c.verifiedAt) <= now &&
        (!c.historical || (config.memoryEnabled && approvedImport(a, c, now))) &&
        c.evidence.every(
          (e) =>
            (p.sources.includes(e.source) || (goals.includes(c) && e.source === c.key)) &&
            (c.historical || Date.parse(e.observedAt) >= Math.max(since, grant(e.source))) &&
            Date.parse(e.observedAt) <= now,
        ),
    )
    .map((c) => ({
      ...c,
      ...(!background && c.investigation && { investigation: undefined }),
      ...(c.historical && { urgent: false }),
      actions:
        !c.historical && config.actionsEnabled
          ? c.actions.filter((x) => x !== 'investigate' || (p.investigate && p.sources.includes('recall')))
          : [],
    }));
  const permitted = accepted.filter((c) => visible(config, c.kind));
  const planned = planDeadlines(
    permitted,
    p,
    now,
    currentGoals(a.continuity, s).filter((g) => g.state === 'active'),
    (c) => fingerprint(a, c),
    hash,
  );
  const results = new Map(
    permitted.map((c, i) => [c, background ? investigation(planned[i], permitted) : planned[i]]),
  );
  const output = accepted.map((c) => results.get(c) ?? c);
  if (context?.snapshot) {
    context.snapshot(await planningInputs(context.db, a, s, Array.from(results.values()), now), estimates);
    return output;
  }
  const activeGoals = currentGoals(a.continuity, s).filter((g) => g.state === 'active');
  if (
    !context ||
    config.shadow ||
    p.shadow ||
    !activeGoals.length ||
    (!background && !p.reliability?.planning)
  )
    return output;
  const matches = await planningInputs(context.db, a, s, Array.from(results.values()), now);
  const planner = {
    ...a,
    settings: { ...p, categories: p.categories.filter((kind) => visible(config, kind)) },
  };
  const forecasts = await outlooks(
    planner,
    s,
    activeGoals,
    matches,
    steps,
    background,
    sources,
    now,
    estimates,
  );
  for (const goal of activeGoals) {
    const plan = forecasts.get(goal.id);
    if (!plan) continue;
    context.plans?.set(goal.id, plan);
    if (
      !p.reliability?.planning ||
      !p.categories.includes('recommendation') ||
      !visible(config, 'recommendation')
    )
      continue;
    const insight = planInsight(goal, plan, now);
    if (insight) output.push(insight);
  }
  return output;
}

export interface Match {
  pendingSync?: boolean;
  row: Item;
  candidate: Candidate;
}
export function match(rows: Item[], candidates: Candidate[], now: number): Match[] {
  const indexed = new Map(candidates.map((c) => [hash(c), c]));
  return rows.flatMap((row) => {
    const candidate = indexed.get(row.digest);
    return candidate && row.expires > now && row.state !== 'withdrawn' && row.state !== 'expired'
      ? [{ row: effectiveItem(row, now), candidate }]
      : [];
  });
}
export function prioritize(entries: Match[], a: Account, now: number, personalizationEnabled = true) {
  const personalize = personalizationEnabled && a.settings.personalize;
  const scores = new Map<string, number>();
  const muted = new Set<string>();
  for (const { row, candidate: c } of entries) {
    if (row.response === 'mute') muted.add(c.kind);
    if (
      personalize &&
      !a.continuity?.rememberFeedback &&
      // Extended learning already applies "fewer" to the rated source. Replaying
      // the inbox row would also penalize unrelated sources and survive a reset.
      !(a.settings.reliability?.learnOutcomes && row.response === 'fewer') &&
      row.updatedAt >= (a.continuity?.rankingSince ?? 0) &&
      row.response === 'fewer'
    ) {
      const days = 7;
      const decay = Math.exp(-Math.max(0, now - row.updatedAt) / (days * 86400000));
      if (decay >= 0.1) scores.set(c.kind, (scores.get(c.kind) ?? 0) - decay);
    }
  }
  const tier = ({ row, candidate: c }: Match) =>
    priorityRank(a.settings, c, row.alert, personalize, a.continuity);
  const score = ({ row, candidate: c }: Match) =>
    (c.classification === 'verified' ? 2 : 0) +
    (row.seen ? 0 : 1) +
    (currentGoals(a.continuity, c).some(
      (g) =>
        g.state === 'active' &&
        (c.key === 'goal:' + g.id ||
          g.links?.some((l) => l.fingerprint === row.fingerprint && currentLink(l, row.digest))),
    )
      ? 2
      : 0) +
    Math.max(-2, scores.get(c.kind) ?? 0) +
    (personalize
      ? feedbackScore(
          c,
          a.signals ?? [],
          now,
          !!a.continuity?.rememberFeedback,
          !!a.settings.reliability?.learnOutcomes,
          !!a.settings.reliability?.learnBehavior && tier({ row, candidate: c }) === 0,
        )
      : 0);
  return entries
    .filter(({ row, candidate: c }) => awake(row, now) && !muted.has(c.kind))
    .sort(
      (a, b) =>
        tier(b) - tier(a) ||
        Number(b.candidate.urgent) - Number(a.candidate.urgent) ||
        (b.candidate.urgent && a.candidate.urgent ? a.row.expires - b.row.expires : 0) ||
        score(b) - score(a) ||
        b.row.createdAt - a.row.createdAt ||
        (a.pendingSync ? a.row.fingerprint : a.row.id).localeCompare(
          b.pendingSync ? b.row.fingerprint : b.row.id,
        ),
    );
}
