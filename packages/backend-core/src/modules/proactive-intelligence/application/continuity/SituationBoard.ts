import { UnappliedSituation } from './UnappliedSituation.js';
import { iso, sameDestination, type Scope } from '../../domain/Insight.js';
import {
  matchesGoal,
  type Goal,
  type Continuity,
  type LinkChoice,
} from '../../domain/continuity/Continuity.js';
import type { Checks } from '../../domain/continuity/Tracking.js';
import type { Match } from '../Selection.js';
import type { Command } from './Contract.js';
import { goalHeadline, progress } from './GoalProgress.js';
import { findings } from './Investigation.js';
import { resolveSituations } from './Situations.js';

type LinkCommand = Extract<Command, { action: 'situation_link' }>;
type Relation = 'verified' | 'confirmed' | 'suggested' | 'excluded' | 'available';
const explanation: Record<Relation, string> = {
  verified: 'Linked by the same source record or the exact message behind a dependency.',
  confirmed: 'Linked by you.',
  suggested: 'Similar wording only. Check the evidence before linking.',
  excluded: 'Excluded by you. Automatic matching is off.',
  available: 'From this destination. No verified connection.',
};
const trusted = (relation: Relation) => relation === 'verified' || relation === 'confirmed';

function eligible(m: Match, goal: Goal) {
  return (
    sameDestination(goal, m.candidate) && !m.candidate.historical && !m.candidate.key.startsWith('goal:')
  );
}

export function changeLink(
  current: Continuity | undefined,
  scope: Scope,
  cmd: LinkCommand,
  matches: Match[],
  now: number,
  automaticLinks: boolean,
) {
  const next = structuredClone(current);
  const goal = next?.goals.find((g) => g.id === cmd.id && sameDestination(g, scope));
  const item = matches.find((m) => m.row.id === cmd.itemId);
  if (
    !next ||
    !goal ||
    !item ||
    !eligible(item, goal) ||
    !sameDestination(item.row, scope) ||
    item.row.expires <= now ||
    item.row.state === 'withdrawn' ||
    item.row.state === 'expired'
  )
    throw new UnappliedSituation(409, 'The situation or source is no longer available.');
  const relation = relationship(goal, item, resolveSituations(matches, next.goals, automaticLinks));
  const allowed = {
    confirm: ['suggested', 'available'],
    exclude: ['suggested', 'confirmed', 'verified'],
    restore: ['excluded'],
  };
  if (!allowed[cmd.decision].includes(relation))
    throw new UnappliedSituation(409, 'That relationship changed. Refresh and review it.');
  const { fingerprint } = item.row;
  const links = (goal.links ?? []).filter((v) => v.fingerprint !== fingerprint);
  if (cmd.decision !== 'restore') {
    // An unavailable source must not block new choices. Preserve its decision
    // across outages and never require a user to restore an invisible exclusion.
    if (cmd.decision === 'confirm' && links.length >= 64) {
      const currentIds = new Set(matches.map((m) => m.row.fingerprint));
      const active = links.filter((link) => !link.excluded && currentIds.has(link.fingerprint));
      if (active.length >= 64)
        throw new UnappliedSituation(400, 'Unlink an update before confirming another.');
    }
    links.push({
      fingerprint,
      source: item.candidate.evidence[0].source,
      kind: item.candidate.kind,
      excluded: cmd.decision === 'exclude',
      at: now,
    });
  }
  goal.links = links;
  const { id, revision, digest, projectId, assistantId } = item.row;
  return { next, expectedItem: { id, revision, digest, projectId, assistantId } };
}

function relationship(goal: Goal, m: Match, links: Map<Match, Goal>): Relation {
  const choice = goal.links?.find((v) => v.fingerprint === m.row.fingerprint);
  if (choice) return choice.excluded ? 'excluded' : 'confirmed';
  if (links.get(m)?.id === goal.id) return 'verified';
  return matchesGoal(goal, m.candidate) ? 'suggested' : 'available';
}

const description = {
  tracked: 'Tracking started',
  findings: 'Investigation updated',
  changed: 'Evidence changed',
  earlier: 'Start time moved earlier',
  later: 'More time available',
  blocked: 'No uninterrupted opening remained',
  recovered: 'An uninterrupted opening became available',
};
function timeline(goal: Goal, choices: Map<string, LinkChoice>, records: Match[]) {
  const events = (goal.changes ?? []).map((change) => ({
    at: iso(change.at),
    detail: 'Goal ' + change.event + ' · ' + change.done + ' manual steps complete',
  }));
  if (!events.length) events.push({ at: iso(goal.changedAt), detail: 'Goal saved' });
  for (const { candidate, row } of records) {
    const choice = choices.get(row.fingerprint);
    if (choice)
      events.push({
        at: iso(choice.at),
        detail: (choice.excluded ? 'Excluded · ' : 'Linked · ') + candidate.title,
      });
    if (choice?.excluded) continue;
    const updates = goal.observations?.filter((o) => o.fingerprint === row.fingerprint) ?? [];
    for (const change of updates) {
      const plan = candidate.planStart !== undefined;
      const label =
        plan && change.event === 'blocked'
          ? 'Remaining steps no longer fit'
          : plan && change.event === 'recovered'
            ? 'Remaining steps fit again'
            : description[change.event];
      events.push({ at: iso(change.at), detail: label + ' · ' + candidate.title });
    }
    if (updates.length && !row.response && !row.seen) continue;
    const action =
      row.response === 'resolve'
        ? 'Marked resolved'
        : row.seen
          ? 'Reviewed'
          : row.revision > 1
            ? 'Updated'
            : 'First seen';
    events.push({ at: iso(row.updatedAt), detail: action + ' · ' + candidate.title });
  }
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 24);
}

// Derive readable text only from the current authorized selection. A link stores
// an opaque fingerprint, never a copy of a conversation or a connected document.
export function situationBoard(
  goal: Goal,
  items: Match[],
  checks: Checks,
  enabled: boolean,
  resolved = resolveSituations(items, [goal], enabled),
) {
  const anchor = items.find((m) => m.candidate.key === 'goal:' + goal.id && resolved.get(m)?.id === goal.id);
  const choices = new Map(goal.links?.map((v) => [v.fingerprint, v]));
  const records: Match[] = anchor ? [anchor] : [];
  const forecast = items.find(
    (m) => m.candidate.key === 'goal:plan:' + goal.id && resolved.get(m)?.id === goal.id,
  );
  if (forecast) records.push(forecast);
  const important: Match[] = [];
  const links = items
    .filter((m) => eligible(m, goal))
    .map((m) => {
      const relation = relationship(goal, m, resolved);
      if (trusted(relation)) important.push(m);
      if (trusted(relation) || relation === 'excluded') records.push(m);
      const { title, summary } = m.candidate;
      return {
        itemId: m.row.id,
        title: title === summary ? title : title + ' · ' + summary.slice(0, 180),
        relationship: relation,
        reason: explanation[relation],
      };
    });
  const steps = progress(goal, checks, enabled);
  const history = timeline(goal, choices, records);
  const pending = important.filter((m) => m.row.state === 'active' && !m.candidate.covered);
  const blockers = pending.filter((m) => ['failure', 'conflict', 'dependency'].includes(m.candidate.kind));
  const deadline = pending
    .filter((m) => m.candidate.planningNote)
    .sort((a, b) => (a.candidate.confirmedDueAt ?? '').localeCompare(b.candidate.confirmedDueAt ?? ''))[0];
  const summary =
    goal.state !== 'active'
      ? 'Goal ' + goal.state + '.'
      : [
          goalHeadline(steps),
          blockers.length ? 'Review ' + blockers.length + ' linked updates for possible blockers.' : '',
        ]
          .filter(Boolean)
          .join(' ');
  const investigation = enabled && goal.state === 'active' ? findings(anchor, pending) : '';
  return {
    id: goal.id,
    title: goal.title,
    summary,
    updatedAt: history[0].at,
    links,
    history,
    ...(goal.state === 'active' &&
      deadline && { plan: deadline.candidate.summary + ' ' + deadline.candidate.planningNote }),
    ...(investigation && { investigation }),
  };
}
