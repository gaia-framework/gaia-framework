import { actionSummary, consumedReadiness } from '../domain/ReleaseOperation.js';
import { preview } from './Effects.js';
import { prepareReport, verifyReport } from './Preparation.js';
import {
  time,
  transition,
  pending,
  effect,
  external,
  done,
  type Assignment,
  type Step,
} from '../domain/Assignment.js';
import type { Evidence } from './Ports.js';

export function retry(
  a: Assignment,
  now: number,
  detail = 'Source unavailable. No new work authorized. Retrying automatically.',
) {
  const delay = Math.min(3600000, 30000 * 2 ** Math.min(7, a.failures++));
  transition(a, now, 'monitoring', detail, now + delay);
}
async function currentGoal(owner: string, a: Assignment, proof: Evidence, now: number) {
  if (!a.goalId) return true;
  const digest = await proof.goalDigest?.(owner, a);
  if (digest && digest === a.goalDigest) return true;
  transition(a, now, 'paused', 'Linked goal changed or is unavailable. Review a new plan before continuing.');
  return false;
}

async function confirmedEffects(owner: string, a: Assignment, proof: Evidence, now: number, fresh?: Step) {
  for (const step of a.steps) {
    if (!effect(step) || step === fresh || (step.status === 'pending' && !step.authorizedAt)) continue;
    // A verified effect can change at the destination while a later step waits.
    // Re-read the same receipt only. Never turn a missing receipt into a dispatch.
    const status =
      step.executionId && step.authorizedAt
        ? await proof.inspect(owner, step.executionId, step, a).catch(() => 'unknown')
        : 'unknown';
    if (status !== 'completed') {
      step.status = 'blocked';
      delete step.verifiedAt;
      transition(a, now, 'uncertain', 'A previous action could not be reverified. No repeat.', now + 60000);
      return false;
    }
    step.status = 'verified';
    step.verifiedAt = time(now);
  }
  return true;
}

export async function prerequisites(
  owner: string,
  a: Assignment,
  proof: Evidence,
  now: number,
  fresh?: Step,
) {
  if (proof.visible && !(await proof.visible(owner, a))) {
    transition(a, now, 'paused', 'Source access changed. Review before resuming.');
    return false;
  }
  if (!(await currentGoal(owner, a, proof, now))) return false;
  if (!(await confirmedEffects(owner, a, proof, now, fresh))) return false;
  // Only explicitly independent read checks may run ahead of an unfinished barrier.
  // Re-read each level on every decision, so an old green result cannot unlock a child.
  const visited = new Set(a.steps.filter((s) => consumedReadiness(a.steps, s)));
  const remaining = new Set(a.steps.filter((s) => external(s) && !visited.has(s)));
  let missing = false;
  while (remaining.size) {
    const targets = [...remaining].filter((step) => ready(a, step, visited));
    if (!targets.length) break;
    const checks = await proof
      .observe(
        owner,
        a,
        targets.map((s) => s.label),
      )
      .catch(() => undefined);
    for (const step of targets) {
      remaining.delete(step);
      visited.add(step);
      const found = checks?.get(step.label);
      record(a, step, found, now);
      missing ||= !found;
    }
  }
  for (const step of remaining) {
    if (done(step) || step.patch || step.dependsOn)
      record(a, step, { done: false, detail: 'Waiting for prerequisite evidence.' }, now);
  }
  if (missing) {
    retry(a, now);
    return false;
  }
  return currentGoal(owner, a, proof, now);
}

function ready(a: Assignment, step: Step, visited: Set<Step>) {
  const dependencies = step.dependsOn
    ? step.dependsOn.map((index) => a.steps[index - 1])
    : a.steps.slice(0, a.steps.indexOf(step)).filter((s) => !external(s));
  return dependencies.every((s) => s && done(s) && (!external(s) || visited.has(s)));
}

function record(
  a: Assignment,
  s: Step,
  found: { done: boolean; detail: string; patch?: string } | undefined,
  now: number,
) {
  if (done(s) && !found?.done)
    a.events.unshift({
      at: time(now),
      message: 'A dependency changed or became unavailable. Rechecking before continuing.',
    });
  s.status = found?.done ? 'verified' : 'blocked';
  s.detail =
    found?.detail.slice(0, 400) || 'Cannot verify. Check Insights access and investigation settings.';
  s.verifiedAt = found?.done ? time(now) : undefined;
  if (s.kind === 'patch' && found?.done && found.patch) s.patch = found.patch;
  else delete s.patch;
}
async function inspect(owner: string, a: Assignment, s: Step, proof: Evidence, now: number) {
  s.executionId ??= await proof.receipt?.(owner, a, s);
  const status = s.executionId ? await proof.inspect(owner, s.executionId, s, a) : 'unknown';
  if (status === 'completed') {
    s.status = 'verified';
    // A draft receipt binds both immutable revisions and the exact actor through
    // the reviewed detail. Keep it unchanged for subsequent readback.
    if (s.kind === 'remind') s.detail = 'Reminder scheduled. Delivery has not been verified.';
    if (s.kind === 'workflow') s.detail = 'Workflow completed. External outcomes require separate evidence.';
    s.verifiedAt = time(now);
    return true;
  }
  if (['cancelled', 'failed'].includes(status)) {
    s.status = 'failed';
    transition(a, now, 'failed', 'Action ' + status + '. Review possible completed effects before retrying.');
  } else if (status === 'unknown' || status === 'needs_attention') {
    transition(
      a,
      now,
      'uncertain',
      'Check the action before taking further action. No automatic repeat.',
      now + 60000,
    );
  } else
    transition(
      a,
      now,
      'running',
      'Workflow ' + status + '. Review its execution for pending requests.',
      now + 15000,
    );
  return false;
}
export async function evaluate(owner: string, a: Assignment, proof: Evidence, now: number) {
  const active = a.steps.find((s) => s.status === 'running');
  if (active && proof.visible && !(await proof.visible(owner, a))) {
    transition(a, now, 'uncertain', 'Source access changed. No repeat.', now + 60000);
    return;
  }
  if (active && !(await inspect(owner, a, active, proof, now))) return;
  for (const s of a.steps) {
    if (s.kind !== 'wait' || done(s) || Date.parse(s.label.slice(5)) > now) continue;
    s.status = 'verified';
    s.verifiedAt = time(now);
    s.detail = 'Scheduled time reached.';
  }
  if (!(await prerequisites(owner, a, proof, now, active))) return;
  a.failures = 0;
  const next = pending(a);
  if (!next) {
    if (a.permission !== 'track') {
      const result = prepareReport(a, now);
      if (!verifyReport(a, result)) {
        transition(
          a,
          now,
          'uncertain',
          'The private report did not match its receipts. Review the evidence.',
        );
        return;
      }
      a.result = result;
    }
    transition(a, now, 'completed', 'All planned checks passed or were confirmed by you.');
  } else if (next.kind === 'wait') {
    transition(a, now, 'monitoring', next.detail, Date.parse(next.label.slice(5)));
  } else if (next.kind === 'manual') {
    const progress =
      a.steps.length > 1 ? ' (' + (a.steps.indexOf(next) + 1) + ' of ' + a.steps.length + ')' : '';
    transition(a, now, 'waiting', 'Confirm when you have finished this step' + progress + '.');
  } else if (effect(next)) {
    if (next.kind === 'merge') {
      const blocker = proof.releaseBlocker
        ? await proof.releaseBlocker(owner, a, next)
        : 'GitHub readiness checks are unavailable.';
      if (blocker) return transition(a, now, 'monitoring', blocker, now + 60000);
    }
    const check = await preview(owner, a, next.kind, next.label, proof);
    if (
      check.detail !== next.detail ||
      ('patch' in check && next.patch !== check.patch) ||
      ('version' in check && check.version !== next.version)
    )
      transition(a, now, 'failed', 'Action target changed. Create a new plan to review it.');
    else {
      const action = actionSummary(next.label);
      const detail = action
        ? (a.releaseGrant ? 'Checks passed to ' : 'Review the request to ') + action + '.'
        : next.detail;
      transition(a, now, 'review', detail, now + 300000);
    }
  } else transition(a, now, 'monitoring', 'Waiting for source verification.', now + 300000);
}
