import { day, iso, type Candidate, type Scope } from '../../domain/Insight.js';
import { currentGoals, type Goal } from '../../domain/continuity/Continuity.js';
import {
  tracker,
  unknownProof,
  type Checks,
  type ConsumerEvidence,
  type Publication,
} from '../../domain/continuity/Tracking.js';
import type { Account, Sources } from '../Ports.js';

export function progress(goal: Goal, results: Checks, enabled: boolean) {
  return goal.steps.map(({ label, done }) => {
    if (!tracker(label)) return { label, done, detail: '' };
    if (goal.state !== 'active' || !enabled)
      return {
        label,
        done: false,
        detail:
          goal.state === 'active' ? 'Turn on background investigations to verify.' : 'Tracking stopped.',
      };
    const proof = results.get(label) ?? unknownProof();
    return { label, done: proof.done, detail: proof.detail };
  });
}
export function investigating(a: Pick<Account, 'continuity' | 'settings'>) {
  return !!(
    a.continuity?.backgroundInvestigations &&
    a.settings.investigate &&
    a.settings.enabled &&
    !a.settings.paused &&
    !a.settings.shadow
  );
}
export async function checkGoals(a: Account, s: Scope, sources: Sources): Promise<Checks> {
  if (!investigating(a) || !a.settings.categories.includes('dependency')) return new Map();
  const active = currentGoals(a.continuity, s).filter(
    (g) => g.state === 'active' && g.steps.some((x) => tracker(x.label)),
  );
  if (!active.length || !sources.checkSteps) return new Map();
  return sources.checkSteps(a, s, active).catch(() => new Map());
}

function discoveryEnabled(a: Account) {
  return (
    investigating(a) &&
    a.settings.categories.includes('dependency') &&
    a.settings.reliability?.discoverDependencies &&
    a.settings.sources.some((id) => id.startsWith('github:'))
  );
}

/** Discovery follows the owner's milestone order and never turns findings into new goals or grants. */
export function confirmedPublications(a: Account, goals: Goal[], checks: Checks): Publication[] {
  if (!discoveryEnabled(a)) return [];
  const published = new Map<string, Publication>();
  for (const goal of goals) {
    if (goal.state !== 'active') continue;
    for (const step of progress(goal, checks, true)) {
      if (!step.done) break;
      const target = tracker(step.label);
      if (target?.kind === 'npm') published.set(step.label, target);
    }
  }
  return [...published.values()];
}

export function consumerDetails(row: ConsumerEvidence) {
  const name = row.target.name + '@' + row.target.version;
  const declared = 'Declares ' + row.target.name + ' (' + row.declaration + '). ';
  const pin = {
    pinned: 'Pins ' + name + '.',
    allows: declared + 'This allows ' + row.target.version + '.',
    newer: declared + 'This requires a newer version than ' + row.target.version + '.',
    older: declared + 'This excludes ' + row.target.version + '. Review an update.',
    review: declared + 'Review against ' + name + '.',
  }[row.relation];
  const status = row.compatibilityFailure
    ? ' A compatibility check failed on the default branch. The cause is unverified.'
    : ' Installation and compatibility are unverified.';
  const resolution = row.resolved
    ? ' The npm lockfile resolves ' + row.target.name + ' to ' + row.resolved + '.'
    : '';
  if (row.compatibility === 'passed')
    return (
      pin +
      resolution +
      ' Matching compatibility checks passed on this commit. Installation and end-to-end compatibility are unverified.'
    );
  if (row.compatibility === 'pending')
    return (
      pin + resolution + ' Compatibility checks are pending. Installation and compatibility are unverified.'
    );
  return pin + resolution + status;
}

const needsReview = (row: ConsumerEvidence) => row.relation === 'older' || row.relation === 'review';

function consumers(a: Account, goal: Goal, checks: Checks) {
  const targets = confirmedPublications(a, [goal], checks);
  const rows = targets
    .flatMap(({ name, version }) => checks.get('npm ' + name + '@' + version)?.consumers ?? [])
    .filter((row) => row.source.startsWith('github:') && a.settings.sources.includes(row.source))
    .sort(
      (x, y) =>
        Number(y.compatibilityFailure) - Number(x.compatibilityFailure) ||
        Number(needsReview(y)) - Number(needsReview(x)) ||
        Number(x.relation === 'pinned') - Number(y.relation === 'pinned') ||
        x.repository.localeCompare(y.repository) ||
        x.manifest.localeCompare(y.manifest),
    );
  const evidence = rows.slice(0, 12).map((row) => ({
    source: row.source,
    label: row.repository + ' · ' + row.manifest,
    url: 'https://github.com/' + row.repository + '/blob/' + (row.head ?? 'HEAD') + '/' + row.manifest,
    excerpt: consumerDetails(row),
    observedAt: iso(Math.max(goal.changedAt, a.grantedAt?.[row.source] ?? 0)),
  }));
  const count = new Set(rows.map((row) => row.repository)).size;
  const failure = rows.find((row) => row.compatibilityFailure);
  const review = rows.some(needsReview);
  const summary = count
    ? ' Found direct dependencies in ' + count + (count === 1 ? ' repository.' : ' repositories.')
    : '';
  return {
    evidence,
    summary:
      summary +
      (failure ? ' A compatibility check failed in ' + failure.repository + '.' : '') +
      (review ? ' Review the version declarations.' : ''),
    note: rows.length > evidence.length ? '\nShowing the first 12 matching declarations.' : '',
  };
}

export function goalHeadline(steps: ReturnType<typeof progress>) {
  const next = steps.find((step) => !step.done);
  return next
    ? 'Next step: ' + next.label + '. ' + next.detail
    : 'All tracked steps are confirmed. Review the goal before marking it complete.';
}

export function goalCandidates(a: Account, s: Scope, now: number, checks: Checks): Candidate[] {
  if (!investigating(a)) return [];
  return currentGoals(a.continuity, s).flatMap((goal): Candidate[] => {
    if (goal.state !== 'active') return [];
    const steps = progress(goal, checks, true);
    const pending = steps.findIndex((x) => !x.done);
    const relevant = pending < 0 ? steps : steps.slice(0, pending + 1);
    const confirmed = relevant.filter((x) => checks.has(x.label));
    if (!confirmed.some((x) => x.done || checks.get(x.label)?.actionable)) return [];
    const evidence = confirmed.map((x) => {
      const proof = checks.get(x.label)!;
      const source = proof.source ?? 'goal:' + goal.id;
      return {
        source,
        label: x.label,
        excerpt: x.detail,
        url: proof.url,
        observedAt: iso(Math.max(goal.changedAt, a.grantedAt?.[source] ?? 0)),
      };
    });
    const linked = consumers(a, goal, checks);
    return [
      {
        ...s,
        key: 'goal:' + goal.id,
        kind: 'dependency',
        classification: 'supported',
        title: goal.title,
        summary: goalHeadline(steps) + linked.summary,
        why: 'Progress follows the order you set. A later check cannot clear an earlier blocker.',
        evidence: [...evidence, ...linked.evidence],
        urgent: false,
        actions: [],
        verifiedAt: iso(now),
        expiresAt: iso(now + day),
        investigation:
          relevant
            .map(
              (x, i) =>
                i +
                1 +
                '. ' +
                x.label +
                ' — ' +
                (x.detail || (x.done ? 'Marked complete by you' : 'Waiting for you')),
            )
            .join('\n') + linked.note,
      },
    ];
  });
}
