import { createHash } from 'node:crypto';
import type { Store } from '../Ports.js';
import { type Assignment, done, external, outcomeConcern } from '../../domain/Assignment.js';
import type { Capabilities } from '../Ports.js';
import type { RecordState } from './Repository.js';
import type { State } from './Contract.js';
import { draft, successor } from './Planning.js';
import { tracker } from '../../../proactive-intelligence/domain/continuity/Tracking.js';

export function settings(c: Capabilities, data: RecordState): State['planning'] {
  const cfg = c.planning;
  if (!cfg?.enabled || cfg.shadow) return;
  const limit = cfg.maxReplans;
  const current = data.planning ?? {
    suggestPlans: false,
    autoReplan: false,
    suggestRoutines: true,
    maxReplans: limit,
  };
  const maxReplans = Math.min(current.maxReplans, limit);
  return { ...current, limit, maxReplans, autoReplan: current.autoReplan && maxReplans > 0 };
}

function category(a: Assignment): keyof NonNullable<State['reliability']> {
  const concern = outcomeConcern(a);
  if (concern) return concern;
  if (a.feedback) return 'corrected';
  if (a.status === 'failed') return 'failed';
  if (a.status !== 'completed' || !a.steps.length || !a.steps.every(done)) return 'uncertain';
  if (a.steps.some((s) => s.status === 'confirmed')) return 'confirmed';
  // Neither a successful dispatch nor elapsed time proves the intended outcome.
  return a.steps.every((s) => s.status === 'verified' && s.verifiedAt && external(s))
    ? 'verified'
    : 'uncertain';
}
export function measure(samples: Assignment[]) {
  const totals = { verified: 0, confirmed: 0, uncertain: 0, failed: 0, corrected: 0, reversed: 0 };
  for (const a of samples) totals[category(a)]++;
  return totals;
}

function reconsider(a: Assignment) {
  if (a.feedback || a.steps.some((s) => s.authorizedAt && !done(s))) return;
  if (a.status === 'completed' && a.auditWarning)
    return outcomeConcern(a) === 'reversed'
      ? 'The verified outcome changed. Review the evidence again.'
      : 'The outcome could not be verified again. Recheck the source when it is available.';
  if (a.status === 'failed') return 'A prerequisite or action failed. Check the target before continuing.';
  if (a.status === 'expired') return 'The time window closed. Review the remaining work.';
  if (a.status === 'paused' && a.detail.startsWith('Linked goal changed'))
    return 'The linked goal changed. Check the remaining steps.';
}

// Called only on an existing assignment transition. No scheduler, provider,
// prompt, notification or preview writes. A decision is committed together
// with the exact source revision that justified it.
export async function reconsiderOnSave(owner: string, a: Assignment, store: Store, c: Capabilities) {
  const cfg = c.planning;
  if (!cfg?.enabled) return;
  const reason = reconsider(a);
  if (!reason) {
    delete a.planningDecision;
    return;
  }
  const evidence = createHash('sha256')
    .update(
      JSON.stringify([
        reason,
        a.goalDigest,
        a.auditWarning,
        a.steps.map((s) => [s.kind, s.status, s.label, s.executionId]),
      ]),
    )
    .digest('hex');
  const last = a.planningDecision;
  if (last?.evidence === evidence && last.shadow === cfg.shadow) {
    last.revision = a.revision;
    return;
  }
  const preferences = await store.planning?.(owner, a);
  const max = Math.min(cfg.maxReplans, preferences?.maxReplans ?? cfg.maxReplans);
  if ((!preferences?.autoReplan && !cfg.shadow) || (a.replanDepth ?? 0) >= max) return;
  const candidate = successor(a);
  a.planningDecision = {
    version: 1,
    at: a.updatedAt,
    revision: a.revision,
    evidence,
    reason,
    steps: cfg.shadow ? undefined : candidate.steps,
    shadow: cfg.shadow,
    previousSteps: a.steps.length,
    removed: candidate.removed.length,
  };
}

export function recommend(max: number) {
  const options: NonNullable<State['recommendations']> = [];
  const replaced = new Set<string>();
  return {
    observe(a: Assignment) {
      if (!max) return;
      if (a.continuation?.origin === 'successor') replaced.add(a.continuation.id);
      if (
        (a.replanDepth ?? 0) >= max ||
        !a.planningDecision?.steps ||
        a.planningDecision.revision !== a.revision
      )
        return;
      const reason = reconsider(a);
      if (reason)
        options.push({ assignmentId: a.id, assignmentRevision: a.revision, title: a.objective, reason });
    },
    results: () => options.filter((o) => !replaced.has(o.assignmentId)).slice(0, 8),
  };
}

export function replacement(source: Assignment, enabled: boolean) {
  const plan = successor(source);
  if (!enabled) return plan;
  const decision = source.planningDecision;
  if (decision?.revision === source.revision && decision.steps && !decision.shadow) {
    if (
      decision.steps.length === plan.steps.length &&
      decision.steps.every((line, i) => line === plan.steps[i])
    )
      plan.explanation.push(decision.reason);
  }
  plan.explanation.push(
    'Plan ' +
      ((source.replanDepth ?? 0) + 2) +
      ' · ' +
      plan.preserved.length +
      (plan.preserved.length === 1 ? ' previous result retained, ' : ' previous results retained, ') +
      plan.removed.length +
      (plan.removed.length === 1 ? ' target requires a new decision.' : ' targets require a new decision.'),
  );
  return plan;
}

// Compile only unambiguous, read-only identifiers. Writes come exclusively
// from explicit steps through the usual operation parser and review.
export function investigate(title: string) {
  if (/(?:;|\r|\n|\sthen\s)/i.test(title) || tracker(title)) return draft(title);
  const refs = title.matchAll(
    /(?:^|\s)(?:([\w-]+\/[\w.-]+#[1-9]\d{0,8})|((?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+)|([\w-]+\/[\w.-]+)\s+(v\d+\.\d+\.\d+))(?=$|[\s,;!?])/g,
  );
  const checks = new Set<string>();
  for (const [, pr, pkg, repo, tag] of refs) {
    const line = pr ? 'pr ' + pr : pkg ? 'npm ' + pkg : 'release ' + repo + ' ' + tag;
    if (tracker(line) && line.length < 285) checks.add(line);
  }
  if (!checks.size || checks.size > 15) return draft(title);
  const lines = [...checks].map((s, i) => (i ? 'after none: ' + s : s));
  const result = draft(title, [...lines, 'Confirm the outcome against the original objective'], false);
  result.explanation.push(
    'These are independent read checks for explicit targets. Confirm final acceptance separately. A release check alone does not verify downstream compatibility.',
  );
  return result;
}
