import type { Match } from '../Selection.js';
import { matchesGoal, type Goal, type Signal } from '../../domain/continuity/Continuity.js';
import type { Candidate } from '../../domain/Insight.js';
import type { Checks } from '../../domain/continuity/Tracking.js';
import { pendingUpdate, related as relatedByEvidence, resolveSituations } from './Situations.js';
import { situationSummary } from './SituationSummary.js';

const readable = (s: string) => s.replaceAll('_', ' ');
function overview(matches: Match[]) {
  if (matches.length === 1) return matches[0].candidate.summary;
  const titles = matches.slice(0, 3).map((m) => m.candidate.title);
  const more = matches.length > 3 ? ' +' + (matches.length - 3) + ' more' : '';
  return matches.length + ' updates · ' + titles.join(' · ') + more;
}

interface Group {
  title: string;
  matches: Match[];
  goal?: Goal;
  anchor?: Match;
}

function groupFor(match: Match, goals: Goal[], resolved: Map<Match, Goal>, anchors: Map<Goal, Match>) {
  const c = match.candidate;
  if (c.urgent) return { key: 'urgent', title: 'Time sensitive' };
  const goal = resolved.get(match);
  if (goal) return { key: 'situation:' + goal.id, title: goal.title, goal, anchor: anchors.get(goal) };
  // A lexical hint may organize the inbox but must not join the verified group.
  const hints = goals.filter(
    (g) => !g.links?.some((l) => l.fingerprint === match.row.fingerprint) && matchesGoal(g, c),
  );
  if (hints.length === 1) return { key: 'topic:' + hints[0].id, title: 'Possible match · ' + hints[0].title };
  return { key: 'category:' + c.kind, title: readable(c.kind) };
}

export function catchUpGroups(items: Match[], goals: Goal[], checks?: Checks) {
  const resolved = resolveSituations(items, goals, !!checks);
  const anchors = new Map<Goal, Match>();
  for (const [match, goal] of resolved) {
    if (match.candidate.key === 'goal:' + goal.id) anchors.set(goal, match);
  }
  const groups = new Map<string, Group>();
  for (const item of items.filter(pendingUpdate)) {
    const { key, ...choice } = groupFor(item, goals, resolved, anchors);
    const group = groups.get(key) ?? { ...choice, matches: [] as Match[] };
    group.matches.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ title, matches, anchor, goal }) => {
    const ordered =
      anchor && matches.includes(anchor) ? [anchor, ...matches.filter((m) => m !== anchor)] : matches;
    return {
      title: title.charAt(0).toUpperCase() + title.slice(1),
      urgent: matches.some((m) => m.candidate.urgent),
      summary: anchor && goal && checks ? situationSummary(anchor, matches, goal, checks) : overview(matches),
      itemIds: ordered.map((m) => m.row.id),
    };
  });
}
export function summarizeFeedback(signals: Signal[]) {
  const groups = new Map<string, Signal[]>();
  const latest = new Map<string, Signal>();
  for (const signal of signals) {
    const previous = latest.get(signal.id);
    if (!previous || previous.at < signal.at) latest.set(signal.id, signal);
  }
  for (const s of latest.values()) {
    const key = JSON.stringify([s.projectId, s.assistantId, s.source, s.kind, s.reason]);
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((rows) => {
    const { kind, reason } = rows[0];
    const behavior = reason.startsWith('behavior_');
    if (rows.length < (behavior ? 3 : 2)) return [];
    const pattern: Record<string, string> = {
      behavior_snoozed: 'were snoozed. A later time might work better.',
      behavior_dismissed: 'were dismissed. I cannot tell whether the timing or the topic was the problem.',
      behavior_resolved_early: 'were resolved early. I should check for completion before following up.',
      behavior_investigated: 'were investigated within an hour. You may want to see similar updates sooner.',
      outcome_useful: 'were helpful. I should look for similar opportunities.',
      outcome_missed: 'needed more attention. I should watch for similar situations.',
      outcome_prefer_voice: 'would have worked better by voice. Your permissions still apply.',
      outcome_prefer_push: 'would have worked better by push. Your permissions still apply.',
      outcome_fewer: 'were too frequent. I should be more selective.',
      outcome_incorrect: 'were inaccurate. I should verify the source more carefully.',
      outcome_bad_timing: 'were poorly timed. I should reconsider when to interrupt.',
      outcome_already_done: 'were already handled. I should check for signs of completion.',
      outcome_accurate: 'were marked accurate. This helps me judge similar evidence.',
      wrong_timing: 'were poorly timed. I should reconsider when to interrupt you.',
      inaccurate: 'were marked inaccurate. I should verify the evidence more carefully.',
      fewer: 'were more frequent than you wanted. I should be more selective.',
      resolve: 'were marked resolved. That alone does not tell me whether they helped.',
    };
    if (!Object.hasOwn(pattern, reason)) return [];
    const prefix = behavior ? 'I noticed a pattern. ' : 'I reviewed your feedback. ';
    return [prefix + rows.length + ' ' + readable(kind) + ' updates ' + pattern[reason]];
  });
}
export function investigation(c: Candidate, candidates: Candidate[]) {
  if (c.investigation || c.historical) return c;
  const linked = candidates.filter((other) => relatedByEvidence(c, other));
  const response: Partial<Record<Candidate['kind'], string>> = {
    failure:
      'Inspect the last failed run and compare it with the most recent successful run before retrying.',
    conflict: 'Check which source is current before changing either record.',
    dependency: 'Confirm the latest head, required checks and approval state before proceeding.',
    commitment: c.covered
      ? 'An existing automation may already cover this commitment. Check it before adding another.'
      : 'Check whether the commitment is still open before scheduling a reminder.',
    meeting: 'Review the accepted time and the linked preparation material before the meeting.',
    trend: 'Check the recent samples against the recovery threshold before intervening.',
    device: 'Check the latest device status before taking action.',
  };
  const note = response[c.kind];
  if (!note && !linked.length) return c;
  const timeline = [...c.evidence].sort((x, y) => Date.parse(x.observedAt) - Date.parse(y.observedAt));
  const span =
    timeline.length > 1 ? ' across ' + new Set(timeline.map((x) => x.source)).size + ' source(s)' : '';
  const related = linked.length
    ? 'Related updates from the same evidence: ' +
      linked
        .slice(0, 3)
        .map((x) => x.title)
        .join(', ') +
      '.'
    : '';
  return {
    ...c,
    investigation: [
      'Checked ' + timeline.length + ' evidence item' + (timeline.length === 1 ? '' : 's') + span + '.',
      related,
      note,
    ]
      .filter(Boolean)
      .join(' '),
  };
}
