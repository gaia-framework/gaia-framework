import { iso } from '../../domain/Insight.js';
import { matchesPhrase } from '../../domain/reliability/Ranking.js';
import { tracker } from '../../domain/continuity/Tracking.js';
import { blockedBy, feasibleJobs, type Work } from './Horizon.js';
import { openings, minute, type Snapshot } from './PlanningSnapshot.js';
import type { PlanningRequest } from './PlanningContract.js';
import { UnappliedSituation } from './UnappliedSituation.js';

type Budget = Exclude<PlanningRequest, { scenario: unknown }>;

function available(snapshot: Snapshot, input: Budget) {
  const { now } = snapshot;
  if (input.availableUntil && input.availableMinutes)
    throw new UnappliedSituation(400, 'Choose a duration or an end time.');
  const requested = input.availableUntil
    ? Date.parse(input.availableUntil) - now
    : (input.availableMinutes ?? 1440) * minute;
  if (requested <= 0 || requested > 1440 * minute)
    throw new UnappliedSituation(400, 'Choose an end time within the next day.');
  const current = openings(snapshot).find((slot) => slot.start <= now && slot.end > now);
  return current ? Math.floor(Math.min(current.end - now, requested) / minute) : 0;
}

function eligible(job: Work, snapshot: Snapshot, minutes: number) {
  const { now, ranked } = snapshot;
  // Muted work can constrain capacity, but must not be suggested on its own.
  if (job.commitment && !ranked.includes(job.commitment)) return false;
  const first = job.steps[0];
  if (!first || job.dependency || job.linked.some(blockedBy) || tracker(first.label)) return false;
  if (job.commitment?.pendingSync || job.commitment?.candidate.historical) return false;
  return first.minutes <= minutes && now + first.minutes * minute <= job.due;
}

// Remove only the first step from the selected job, then test whether any
// previously feasible, earlier deadline would lose its place.
function protectsDeadlines(snapshot: Snapshot, candidate: Work, breakTie: (a: Work, b: Work) => number) {
  const { jobs, now, end } = snapshot;
  const pending = jobs.filter((j) => j.due > now && j.due <= end && j.due <= candidate.due);
  const free = openings(snapshot);
  const protectedJobs = feasibleJobs(pending, free, breakTie);
  const after = now + candidate.steps[0].minutes * minute;
  const other = pending.filter((j) => protectedJobs.has(j) && j !== candidate);
  if (protectedJobs.has(candidate) && candidate.steps.length > 1)
    other.push({ ...candidate, steps: candidate.steps.slice(1) });
  const left = free
    .map((slot) => ({ ...slot, start: Math.max(after, slot.start) }))
    .filter((slot) => slot.end > slot.start);
  return feasibleJobs(other, left).size === other.length;
}

function ownerPriority(snapshot: Snapshot, job: Work) {
  const subject = job.commitment?.candidate ?? {
    kind: 'commitment' as const,
    classification: 'supported' as const,
    title: job.goal!.title,
    summary: job.steps[0].label,
    evidence: [],
  };
  const index = snapshot.priorities.findIndex((phrase) => matchesPhrase(phrase, subject));
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function priority(snapshot: Snapshot, job: Work) {
  return (
    snapshot.ranked.findIndex(
      (item) =>
        job.linked.includes(item) || item === job.commitment || item.candidate.key === 'goal:' + job.id,
    ) + 1 || Number.MAX_SAFE_INTEGER
  );
}

function recommend(snapshot: Snapshot, job: Work) {
  const first = job.steps[0];
  const manual = job.goal?.steps[job.positions?.[0] ?? 0]?.minutes;
  const history = job.commitment?.candidate.effortHistory ?? snapshot.estimates.get(first.label);
  const estimateSource = manual ? 'owner' : history ? 'history' : 'default';
  const due = Number.isFinite(job.due)
    ? ' The deadline is ' +
      new Date(job.due).toLocaleString('en', { timeZone: snapshot.zone, timeZoneName: 'short' }) +
      '.'
    : '';
  const reason =
    (estimateSource === 'default'
      ? 'This might fit using your default preparation time. Confirm the effort before starting.'
      : 'The next open step fits the current uninterrupted window.') + due;
  return {
    ...(job.goal ? { goalId: job.id, step: first.label } : { itemId: job.commitment!.row.id }),
    title: job.goal?.title ?? job.commitment!.candidate.title,
    estimatedMinutes: first.minutes,
    estimateSource,
    reason,
  };
}

export function nextAction(snapshot: Snapshot, input: Budget) {
  const { now, limitations, cal, revision } = snapshot;
  const availableMinutes = available(snapshot, input);
  const result = { revision, asOf: iso(now), limitations, availableMinutes };
  if (cal.incomplete || !cal.zoneSupported || snapshot.incomplete) return { ...result, status: 'uncertain' };
  const candidates = snapshot.jobs.filter(
    (job) => (!input.goalId || job.id === input.goalId) && eligible(job, snapshot, availableMinutes),
  );
  // When only one tied job can fit, protect the same work we would recommend.
  const breakTie = (a: Work, b: Work) =>
    ownerPriority(snapshot, a) - ownerPriority(snapshot, b) ||
    priority(snapshot, a) - priority(snapshot, b) ||
    a.steps[0].minutes - b.steps[0].minutes ||
    a.id.localeCompare(b.id);
  candidates.sort((a, b) => a.due - b.due || breakTie(a, b));
  const selected = candidates.find((job) => protectsDeadlines(snapshot, job, breakTie));
  if (!selected) return { ...result, status: 'no_fit' };
  const recommendation = recommend(snapshot, selected);
  return { ...result, status: 'recommended', recommendation };
}
