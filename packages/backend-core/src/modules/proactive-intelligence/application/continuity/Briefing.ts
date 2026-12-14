import type { Match } from '../Selection.js';
import { matchesGoal, type Goal, type Signal } from '../../domain/continuity/Continuity.js';
import type { Candidate } from '../../domain/Insight.js';

const readable = (s: string) => s.replaceAll('_', ' ');
export function catchUpGroups(items: Match[], goals: Goal[]) {
  const groups = new Map<string, Match[]>();
  for (const match of items) {
    const { row, candidate: c } = match;
    if (row.seen || row.reviewedDigest === row.digest || c.historical || c.covered) continue;
    const goal = goals.find((g) => matchesGoal(g, c));
    const key = c.urgent ? 'Time sensitive' : (goal?.title ?? readable(c.kind));
    const title = key.charAt(0).toUpperCase() + key.slice(1);
    groups.set(title, [...(groups.get(title) ?? []), match]);
  }
  return [...groups].map(([title, matches]) => ({
    title,
    urgent: matches.some((m) => m.candidate.urgent),
    summary:
      matches.length === 1
        ? matches[0].candidate.summary
        : matches.length +
          ' updates · ' +
          matches
            .slice(0, 3)
            .map((m) => m.candidate.title)
            .join(' · ') +
          (matches.length > 3 ? ' +' + (matches.length - 3) + ' more' : ''),
    itemIds: matches.map((m) => m.row.id),
  }));
}
export function summarizeFeedback(signals: Signal[]) {
  const groups = new Map<string, Signal[]>();
  for (const s of signals) {
    const key = s.kind + '-' + s.reason;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()]
    .filter((rows) => rows.length >= 2)
    .map((rows) => {
      const { kind, reason } = rows[0];
      const pattern = {
        wrong_timing: 'were poorly timed. I should reconsider when to interrupt you.',
        inaccurate: 'were marked inaccurate. I should verify the evidence more carefully.',
        fewer: 'were more frequent than you wanted. I should be more selective.',
        resolve: 'were marked resolved. That alone does not tell me whether they helped.',
      };
      return (
        'I reviewed your feedback. ' + rows.length + ' ' + readable(kind) + ' updates ' + pattern[reason]
      );
    });
}
export function investigation(c: Candidate, candidates: Candidate[]) {
  if (c.investigation || c.historical) return c;
  const linked = candidates.filter(
    (other) =>
      other !== c &&
      !other.historical &&
      other.evidence.some((y) =>
        c.evidence.some(
          (x) =>
            x.source === y.source &&
            ((x.messageId && x.messageId === y.messageId) ||
              (x.url && x.url === y.url) ||
              (x.conversationId && x.conversationId === y.conversationId)),
        ),
      ),
  );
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
