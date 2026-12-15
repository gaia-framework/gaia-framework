import type { Match } from '../Selection.js';
import { sameDestination } from '../../domain/Insight.js';

// Read only the already-linked, authorized updates for this situation. Never
// discover a new association on the strength of coincident timing.
function failureTime({ candidate }: Match) {
  if (candidate.kind !== 'dependency' || candidate.classification !== 'verified') return;
  const check = candidate.evidence.find(
    (e) => e.source.startsWith('github:') && / failed · Head [a-f0-9]{40}$/i.test(e.excerpt),
  );
  if (check) return Date.parse(check.observedAt);
}

function incidentTime({ candidate }: Match) {
  if (candidate.classification !== 'verified') return;
  if (candidate.kind !== 'failure' && candidate.kind !== 'device') return;
  return Date.parse(candidate.evidence[0].observedAt);
}

function overlap(items: Match[]) {
  const incidents = items.filter((item) => incidentTime(item) !== undefined);
  for (const item of items) {
    const failed = failureTime(item);
    if (!failed) continue;
    for (const other of incidents) {
      if (item.row.userId !== other.row.userId || !sameDestination(item.candidate, other.candidate)) continue;
      const incident = incidentTime(other)!;
      const delta = Math.abs(failed - incident);
      if (!(delta <= 30 * 60_000)) continue;
      const source = other.candidate.kind === 'device' ? 'device error' : 'activity failure';
      return (
        'A linked ' +
        source +
        ' and a failed GitHub check were recorded within 30 minutes of each other. ' +
        'Compare their timelines before retrying. A shared cause is unverified.'
      );
    }
  }
}

export function findings(anchor: Match | undefined, pending: Match[]) {
  const notes = pending
    .filter((m) => m.candidate.investigation)
    .sort((a, b) => Number(!!failureTime(b)) - Number(!!failureTime(a)))
    .slice(0, 2)
    .map((m) => m.candidate.investigation);
  return [
    overlap(pending),
    ...notes,
    anchor?.candidate.investigation,
    ...(anchor?.candidate.evidence
      .filter((e) => e.source.startsWith('github:'))
      .map((e) => e.label + ' · ' + e.excerpt) ?? []),
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 3800);
}
