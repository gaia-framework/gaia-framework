import { UnappliedSituation } from './UnappliedSituation.js';
import { iso, sameDestination, type Scope } from '../../domain/Insight.js';
import {
  currentLink,
  matchesGoal,
  type LinkRelation,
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
const meaning: Record<LinkRelation, string> = {
  relatesTo: 'This update relates to the goal.',
  dependsOn: 'The goal depends on this update.',
  blocks: 'This update blocks the goal.',
  supports: 'This update supports the goal.',
  verifies: 'This update verifies a result.',
  supersedes: 'This update replaces a previous result.',
  fulfills: 'This update fulfills a commitment.',
};
const trusted = (relation: Relation) => relation === 'verified' || relation === 'confirmed';

function eligible(m: Match, goal: Goal) {
  return (
    sameDestination(goal, m.candidate) &&
    sameDestination(m.row, m.candidate) &&
    !m.candidate.historical &&
    !m.candidate.key.startsWith('goal:')
  );
}

function validateDecision(cmd: LinkCommand, item: Match, goal: Goal, relation: Relation) {
  if (cmd.relation && (cmd.decision !== 'confirm' || cmd.itemRevision === undefined))
    throw new UnappliedSituation(400, 'A relationship requires a specific update revision.');
  if (cmd.itemRevision !== undefined && cmd.itemRevision !== item.row.revision)
    throw new UnappliedSituation(409, 'This update changed. Refresh and review the evidence.');
  const prior = goal.links?.find((choice) => choice.fingerprint === item.row.fingerprint);
  if (cmd.decision === 'confirm' && prior?.sourceDigest && !cmd.relation)
    throw new UnappliedSituation(409, 'Review the changed evidence and confirm its relationship.');
  const allowed = {
    confirm: cmd.relation ? ['suggested', 'available', 'verified', 'confirmed'] : ['suggested', 'available'],
    exclude: ['suggested', 'confirmed', 'verified'],
    restore: ['excluded'],
  };
  if (!allowed[cmd.decision].includes(relation))
    throw new UnappliedSituation(409, 'That relationship changed. Refresh and review it.');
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
  validateDecision(cmd, item, goal, relation);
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
      ...(cmd.relation && { relation: cmd.relation, sourceDigest: item.row.digest }),
      at: now,
    });
  }
  goal.links = links;
  const { id, revision, digest, projectId, assistantId } = item.row;
  return { next, expectedItem: { id, revision, digest, projectId, assistantId } };
}

function relationship(goal: Goal, m: Match, links: Map<Match, Goal>): Relation {
  const choice = goal.links?.find((v) => v.fingerprint === m.row.fingerprint);
  if (choice?.excluded) return 'excluded';
  if (choice) return currentLink(choice, m.row.digest) ? 'confirmed' : 'suggested';
  if (links.get(m)?.id === goal.id) return 'verified';
  return matchesGoal(goal, m.candidate) ? 'suggested' : 'available';
}

function reviewLink(m: Match, status: Relation, choice?: LinkChoice) {
  const { title, summary } = m.candidate;
  const relation = choice?.relation ?? (trusted(status) ? 'relatesTo' : undefined);
  const needsReview = !!choice && status === 'suggested';
  let reason = explanation[status];
  if (needsReview) reason = 'Evidence changed. Review this update before using it again.';
  else if (choice?.relation) reason += ' ' + meaning[choice.relation];
  return {
    itemId: m.row.id,
    itemRevision: m.row.revision,
    title: title === summary ? title : title + ' · ' + summary.slice(0, 180),
    relationship: status,
    relation,
    needsReview,
    reason,
  };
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
function timelineAction(row: Match['row']) {
  if (row.response === 'resolve') return 'Marked resolved';
  if (row.seen) return 'Reviewed';
  if (row.revision > 1) return 'Updated';
  return 'First seen';
}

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
    const action = timelineAction(row);
    events.push({ at: iso(row.updatedAt), detail: action + ' · ' + candidate.title });
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  return events.slice(0, 24);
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
  const linkReview = { verified: 0, confirmed: 0, suggested: 0, needsReview: 0, excluded: 0 };
  const links = items
    .filter((m) => eligible(m, goal))
    .map((m) => {
      const relation = relationship(goal, m, resolved);
      if (trusted(relation)) important.push(m);
      if (trusted(relation) || relation === 'excluded') records.push(m);
      const link = reviewLink(m, relation, choices.get(m.row.fingerprint));
      if (link.needsReview) linkReview.needsReview++;
      else if (relation !== 'available') linkReview[relation]++;
      return link;
    });
  const steps = progress(goal, checks, enabled);
  const history = timeline(goal, choices, records);
  const pending = important.filter((m) => m.row.state === 'active' && !m.candidate.covered);
  const blockers = pending.filter(
    (m) =>
      choices.get(m.row.fingerprint)?.relation === 'blocks' ||
      ['failure', 'conflict', 'dependency'].includes(m.candidate.kind),
  );
  const deadline = pending
    .filter((m) => m.candidate.planningNote)
    .sort((a, b) => (a.candidate.confirmedDueAt ?? '').localeCompare(b.candidate.confirmedDueAt ?? ''))[0];
  const summary =
    goal.state !== 'active'
      ? 'Goal ' + goal.state + '.'
      : [
          goalHeadline(steps),
          linkReview.needsReview ? 'Changed evidence needs review (' + linkReview.needsReview + ').' : '',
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
    linkReview,
    history,
    ...(goal.state === 'active' &&
      deadline && { plan: deadline.candidate.summary + ' ' + deadline.candidate.planningNote }),
    ...(investigation && { investigation }),
  };
}
