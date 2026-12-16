import { createHash } from 'node:crypto';
import { effect, time, type Assignment, type Step } from '../domain/Assignment.js';
import { isRelease, operation } from '../domain/ReleaseOperation.js';
import { permitted } from './Effects.js';
import type { Capabilities } from './Ports.js';

export function validRelease(steps: Step[], caps: Capabilities) {
  return (
    !!caps.releases &&
    steps.some(effect) &&
    steps.every((step) => {
      if (effect(step)) {
        if (step.kind === 'draft-pr') return permitted(caps, 'draft-pr');
        if (!isRelease(step.kind) || !permitted(caps, step.kind)) return false;
        return (
          operation(step.label)?.kind === step.kind &&
          !!step.detail &&
          (step.kind !== 'apply-patch' || !!step.patch)
        );
      }
      return !['manual', 'appointment'].includes(step.kind);
    })
  );
}

// Only the results of read-only checks can change while the plan waits.
// Bind every write, its reviewed inputs and its position, including the complete diff.
function fingerprint(a: Assignment) {
  const plan = a.steps.map((s) => [s.kind, s.label, s.dependsOn, effect(s) ? [s.detail, s.patch] : null]);
  return createHash('sha256')
    .update(
      JSON.stringify([
        a.id,
        a.projectId,
        a.assistantId,
        a.goalId,
        a.goalDigest,
        a.repositoryGrants,
        a.expiresAt,
        a.permission,
        a.changeLimit,
        plan,
      ]),
    )
    .digest('hex');
}

export function grantRelease(a: Assignment, policyRevision: number, now: number) {
  a.releaseGrant = { policyRevision, fingerprint: fingerprint(a), at: time(now) };
  a.events.unshift({
    at: time(now),
    message: 'You authorized the listed release operations once, in order, until expiry.',
  });
}

export function currentGrant(a: Assignment, caps: Capabilities, revision: number) {
  return (
    a.permission === 'release' &&
    a.releaseGrant?.policyRevision === revision &&
    validRelease(a.steps, caps) &&
    a.releaseGrant.fingerprint === fingerprint(a)
  );
}
