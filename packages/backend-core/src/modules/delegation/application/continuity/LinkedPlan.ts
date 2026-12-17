import type { Draft, Destination } from './Contract.js';
import type { DelegationService } from '../DelegationService.js';
import { tracker } from '../../../proactive-intelligence/domain/continuity/Tracking.js';
import { conflict } from './Objectives.js';

// Only the owner's exact read milestones can supply additional checks.
// Keep writes, assistant interpretations and third-party source text out.
export async function linkedPlan(
  service: DelegationService,
  owner: string,
  scope: Destination,
  goalId: string,
  digest: string,
  plan: Draft,
) {
  const target = { ...scope, goalId };
  const milestones = await service.proof.goal(owner, target);
  if (!milestones || (await service.proof.goalDigest?.(owner, target)) !== digest) conflict();
  const existing = new Set(plan.steps.map((s) => s.replace(/^after (?:none|[\d,]+): /, '')));
  const additional = [...new Set(milestones.filter((m) => tracker(m) && !existing.has(m)))];
  if (!additional.length) return plan;

  // Never renumber a previously reviewed graph or move a check across an effect.
  const room = Math.min(16, service.capabilities.maxSteps) - plan.steps.length;
  const canAdd =
    plan.permission === 'track' && additional.length <= room && additional.every((m) => m.length <= 285);
  if (!canAdd) {
    plan.explanation.push(
      'Review the outstanding Insights checks before any action. Add prerequisites in a separate plan if necessary.',
    );
    plan.explanation.push(...additional.slice(0, 4));
    return plan;
  }

  plan.steps.push(...additional.map((m) => 'after none: ' + m));
  plan.explanation.push(
    'Included ' +
      additional.length +
      ' outstanding read checks from the linked Insights goal. They can run alongside the original steps.',
  );
  return plan;
}
