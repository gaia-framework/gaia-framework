import { createHash, randomUUID } from 'node:crypto';
import { checkGoals, goalCandidates, investigating } from './continuity/GoalProgress.js';
import { investigation } from './continuity/Briefing.js';
import { visible } from '../domain/CategoryPolicy.js';
import type { Checks } from '../domain/continuity/Tracking.js';
import { currentGoals, matchesGoal, weight } from '../domain/continuity/Continuity.js';
import type { Account, Item, Sources, SourceDiagnostic } from './Ports.js';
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
export function reference(a: Account, c: Candidate, now: number): Item {
  return {
    ...destination(c),
    userId: a.userId,
    fingerprint: digest([a.userId, c.projectId, c.assistantId, c.kind, c.key]),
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
export function present(row: Item, candidate: Candidate, now: number): Insight {
  const { key: _key, covered: _covered, ...content } = candidate;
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
export async function collect(
  sources: Sources,
  a: Account,
  s: Scope,
  now: number,
  config: InsightSettings,
  report?: (event: SourceDiagnostic) => void,
  checked?: Checks,
) {
  const p = a.settings;
  if (!config.enabled || !p.enabled || p.paused || !p.sources.length || !(await sources.valid(a.userId, s)))
    return [];
  const grant = (key: string) => a.grantedAt?.[key] ?? a.since;
  const since = Math.max(a.since, grant('project:' + s.projectId), grant('assistant:' + s.assistantId));
  const account = { ...a, since };
  const candidates = await sources.collect(account, s, now, report);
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
  if (!background) return accepted;
  const permitted = accepted.filter((c) => visible(config, c.kind));
  return accepted.map((c) => (visible(config, c.kind) ? investigation(c, permitted) : c));
}

export interface Match {
  row: Item;
  candidate: Candidate;
}
export function match(rows: Item[], candidates: Candidate[], now: number): Match[] {
  const indexed = new Map(candidates.map((c) => [hash(c), c]));
  return rows.flatMap((row) => {
    const candidate = indexed.get(row.digest);
    return candidate && row.expires > now && row.state !== 'withdrawn' && row.state !== 'expired'
      ? [{ row, candidate }]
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
      row.updatedAt >= (a.continuity?.rankingSince ?? 0) &&
      ['fewer', 'inaccurate', 'wrong_timing'].includes(row.response ?? '')
    ) {
      // Wrong timing is a short-lived scheduling signal. Do not turn one
      // bad interruption into an indefinite veto on an entire category.
      const days = row.response === 'wrong_timing' ? 1 : 7;
      const decay = Math.exp(-Math.max(0, now - row.updatedAt) / (days * 86400000));
      if (decay >= 0.1) scores.set(c.kind, (scores.get(c.kind) ?? 0) - decay);
    }
  }
  const learned = (c: Candidate) =>
    personalize && a.continuity?.rememberFeedback
      ? (a.signals ?? []).reduce((sum, s) => sum + weight(s, c, now), 0)
      : 0;
  const score = ({ row, candidate: c }: Match) =>
    (c.classification === 'verified' ? 2 : 0) +
    (row.seen ? 0 : 1) +
    (currentGoals(a.continuity, c).some((g) => matchesGoal(g, c)) ? 2 : 0) +
    (personalize && c.evidence.some((e) => e.label === 'Stated priority') ? 3 : 0) +
    // Repeated, scoped feedback can outweigh the verified-source bonus (+2),
    // but never the stated priority bonus (+3) or the urgency tier.
    Math.max(a.continuity?.rememberFeedback ? -2.5 : -2, (scores.get(c.kind) ?? 0) - learned(c));
  return entries
    .filter(({ row, candidate: c }) => awake(row, now) && !muted.has(c.kind))
    .sort(
      (a, b) =>
        Number(b.candidate.urgent) - Number(a.candidate.urgent) ||
        score(b) - score(a) ||
        b.row.createdAt - a.row.createdAt ||
        a.row.id.localeCompare(b.row.id),
    );
}
