import { day, iso, type Candidate, type Scope } from '../../domain/Insight.js';
import { currentGoals, type Goal } from '../../domain/continuity/Continuity.js';
import { tracker, unknownProof, type Checks } from '../../domain/continuity/Tracking.js';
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
export function investigating(a: Account) {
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
    const summary =
      pending < 0
        ? 'All tracked steps are confirmed. Review the goal before marking it complete.'
        : 'Next step: ' + steps[pending].label + '. ' + steps[pending].detail;
    return [
      {
        ...s,
        key: 'goal:' + goal.id,
        kind: 'dependency',
        classification: 'supported',
        title: goal.title,
        summary,
        why: 'Progress follows the order you set. A later check cannot clear an earlier blocker.',
        evidence,
        urgent: false,
        actions: [],
        verifiedAt: iso(now),
        expiresAt: iso(now + day),
        investigation: relevant
          .map(
            (x, i) =>
              i +
              1 +
              '. ' +
              x.label +
              ' — ' +
              (x.detail || (x.done ? 'Marked complete by you' : 'Waiting for you')),
          )
          .join('\n'),
      },
    ];
  });
}
