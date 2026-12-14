import { tracker, type Checks, type ConsumerEvidence } from '../../domain/continuity/Tracking.js';
import type { Match } from '../Selection.js';
import { consumerDetails, goalHeadline, progress } from './GoalProgress.js';
import type { Goal } from '../../domain/continuity/Continuity.js';

function list(labels: string[]) {
  const names = [...new Set(labels)];
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '');
}

function consumerSummary(rows: ConsumerEvidence[]) {
  if (!rows.length) return '';
  const repositories = new Map<string, Set<string>>();
  for (const row of rows) {
    const status = repositories.get(row.repository) ?? new Set<string>();
    status.add(row.compatibilityFailure ? 'failure' : row.relation);
    repositories.set(row.repository, status);
  }
  const pinned: string[] = [];
  const allowed: string[] = [];
  const review: string[] = [];
  const failed: string[] = [];
  for (const [repo, states] of repositories) {
    if (states.has('failure')) failed.push(repo);
    else if (states.size === 1 && states.has('pinned')) pinned.push(repo);
    else if ([...states].every((s) => s === 'allows' || s === 'pinned')) allowed.push(repo);
    else review.push(repo);
  }
  return [
    pinned.length && 'Exact pins: ' + list(pinned) + '.',
    allowed.length && 'Version ranges allow the update: ' + list(allowed) + '.',
    review.length && 'Check the declared versions in ' + list(review) + '.',
    failed.length && 'Compatibility check failed in ' + list(failed) + '. The cause is unverified.',
    'Declarations alone do not confirm installation or readiness.',
  ]
    .filter(Boolean)
    .join(' ');
}

function milestones(anchor: Match, checks: Checks) {
  const { evidence, key } = anchor.candidate;
  const facts: string[] = [];
  // Restrict the summary to evidence actually displayed in this item. Checks can
  // contain other goals, later milestones, or declarations beyond the display cap.
  for (const entry of evidence) {
    const step = tracker(entry.label);
    const proof = checks.get(entry.label);
    if (
      !step ||
      !proof?.done ||
      (proof.source ?? key) !== entry.source ||
      proof.detail !== entry.excerpt ||
      proof.url !== entry.url
    )
      continue;
    switch (step.kind) {
      case 'release':
        facts.push(step.repo + ' ' + step.tag + ' published on GitHub.');
        break;
      case 'pr':
        facts.push(step.repo + '#' + step.number + ' merged.');
        break;
      case 'consumer':
        facts.push(step.repo + ' pins ' + step.name + '@' + step.version + ' in its root manifest.');
        break;
      case 'npm': {
        facts.push(step.name + '@' + step.version + ' published on npm.');
        const rows = (proof.consumers ?? []).filter(
          (row) =>
            row.target.name === step.name &&
            row.target.version === step.version &&
            evidence.some(
              (e) =>
                e.source === row.source &&
                e.label === row.repository + ' · ' + row.manifest &&
                e.excerpt === consumerDetails(row),
            ),
        );
        if (rows.length) facts.push(consumerSummary(rows));
      }
    }
  }
  return facts.join(' ');
}

export function situationSummary(anchor: Match, links: Match[], goal: Goal, checks: Checks) {
  const others = links.filter((m) => m !== anchor);
  const current = milestones(anchor, checks);
  return [
    current,
    goalHeadline(progress(goal, checks, true)).trim(),
    others.length && 'Linked updates: ' + list(others.map((m) => m.candidate.title)) + '.',
  ]
    .filter(Boolean)
    .join(' ');
}
