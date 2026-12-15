import {
  currentGoals,
  type Continuity,
  type Goal,
  type Observation,
} from '../../domain/continuity/Continuity.js';
import type { Item } from '../Ports.js';
import { digest, type Match } from '../Selection.js';
import { latestStarts } from '../../domain/reliability/Planning.js';
import { sameDestination, type Candidate, type Preferences, type Scope } from '../../domain/Insight.js';
import { investigating } from './GoalProgress.js';
import { resolveSituations } from './Situations.js';

function eventFor(
  previous: Observation | undefined,
  row: Item,
  window?: number,
  finding?: string,
  schedule = false,
): Observation['event'] | undefined {
  if (!previous) return 'tracked';
  // A replanned schedule also changes its summary. Prefer the more specific
  // timing event when both versions have a comparable start.
  const moved =
    schedule && window !== undefined && previous.window !== undefined && previous.window !== window;
  if (!moved && previous.version !== row.digest) return 'changed';
  if (window === undefined || previous.window === window)
    return finding && previous.finding !== finding ? 'findings' : undefined;
  if (window === 0) return 'blocked';
  if (previous.window === undefined) return;
  if (previous.window === 0) return 'recovered';
  return window < previous.window ? 'earlier' : 'later';
}

// Retain the latest baseline for each current source in addition to the 64
// most recent events. Dropping a baseline would fabricate a new event on every
// subsequent sweep when 64 manual links and an automatic milestone coexist.
function record(goal: Goal, matches: Match[], starts: Map<Candidate, number>, now: number) {
  const seen = new Set(matches.map((m) => m.row.fingerprint));
  const history = goal.observations?.filter((o) => seen.has(o.fingerprint)) ?? [];
  const baseline = new Map([...history].reverse().map((o) => [o.fingerprint, o]));
  const events: Observation[] = [];
  let updated = history.length !== (goal.observations?.length ?? 0);
  for (const { row, candidate } of matches) {
    const previous = baseline.get(row.fingerprint);
    const window = starts.get(candidate);
    const finding = candidate.investigation ? digest(candidate.investigation) : undefined;
    const event = eventFor(previous, row, window, finding, candidate.planStart !== undefined);
    if (event) {
      events.push({ at: now, fingerprint: row.fingerprint, version: row.digest, finding, window, event });
    } else if (previous && previous.window !== window) {
      // Enabling planning sets a baseline without claiming the deadline moved.
      previous.window = window;
      updated = true;
    }
  }
  if (!events.length && !updated) return false;
  const retained = new Set<string>();
  goal.observations = [...events, ...history].filter((o, index) => {
    const keep = index < 64 || !retained.has(o.fingerprint);
    retained.add(o.fingerprint);
    return keep;
  });
  return true;
}

export function observeSituations(
  c: Continuity,
  p: Preferences,
  scope: Scope,
  rows: Item[],
  inputs: Map<string, Candidate>,
  now: number,
) {
  const goals = currentGoals(c, scope).filter((g) => g.state === 'active');
  if (!goals.length || p.shadow || p.paused || !p.enabled) return false;
  const matches: Match[] = [];
  for (const row of rows) {
    const candidate = inputs.get(row.digest);
    if (candidate && !candidate.historical && sameDestination(scope, candidate))
      matches.push({ row, candidate });
  }
  const resolved = resolveSituations(matches, goals, investigating({ settings: p, continuity: c }));
  const policy = p.reliability;
  const starts =
    policy?.planning && policy.predictiveAlerts
      ? latestStarts(
          matches.map((m) => m.candidate),
          policy,
          now,
          0,
        )
      : new Map<Candidate, number>();
  for (const { candidate } of matches) {
    if (
      policy?.planning &&
      policy.predictiveAlerts &&
      candidate.key.startsWith('goal:plan:') &&
      candidate.planStart !== undefined
    )
      starts.set(candidate, candidate.planStart);
  }
  let updated = false;
  for (const goal of goals) {
    if (
      record(
        goal,
        matches.filter((m) => resolved.get(m)?.id === goal.id),
        starts,
        now,
      )
    )
      updated = true;
  }
  return updated;
}
