import { iso, day, type Candidate } from '../../domain/Insight.js';

// Bound to the evidence digest. Only aggregate counts are stored with this grant.
export function evidenceCounts(candidate: Candidate, now: number) {
  const records = candidate.evidence;
  const sources = new Set(records.map((record) => record.source)).size;
  const recent = records.filter((record) => now - Date.parse(record.observedAt) < day).length;
  return JSON.stringify({ sources, total: records.length, recent });
}

export function evidenceReport(candidate: Candidate, now: number) {
  const { sources, total, recent } = JSON.parse(evidenceCounts(candidate, now));
  const timeline = [...candidate.evidence]
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))
    .slice(0, 6)
    .map((e) => '• ' + e.observedAt + ' · ' + e.label + ' · ' + e.excerpt.slice(0, 160));
  return [
    candidate.title,
    'Evidence report · checked ' + iso(now),
    'Classification · ' + candidate.classification,
    'Sources · ' + sources + '   Records · ' + total + '   In the previous day · ' + recent,
    ...(recent < total ? [`${total - recent} older records. Check for changes before acting.`] : []),
    ...(total > timeline.length ? [`Showing the ${timeline.length} most recent records.`] : []),
    ...timeline,
    'Valid through ' + candidate.expiresAt + ' or until the evidence changes.',
  ].join('\n');
}
