import { consumedReadiness } from '../domain/ReleaseOperation.js';
import { effect, external, time, type Assignment, type Step } from '../domain/Assignment.js';
import type { Evidence } from './Ports.js';

const day = 86_400_000;
type Observation = 'matched' | 'changed' | 'unknown';

async function inspectReceipt(
  owner: string,
  row: Assignment,
  step: Step,
  proof: Evidence,
): Promise<Observation> {
  if (!step.executionId || !step.authorizedAt) return 'unknown';
  // Never call receipt recovery, reserve, dispatch or cancel an effect on this path.
  const current = await proof.inspect(owner, step.executionId, step, row).catch(() => 'unknown');
  if (current === 'completed') return 'matched';
  return ['failed', 'cancelled', 'paused', 'needs_attention'].includes(current) ? 'changed' : 'unknown';
}

/** Fresh samples supplement the signed-off history. They must not rewrite original evidence. */
export async function sampleOutcome(owner: string, a: Assignment, proof: Evidence, now: number) {
  const copy = structuredClone(a);
  const sources = copy.steps
    .filter((s) => external(s) && !consumedReadiness(copy.steps, s))
    .map((s) => s.label);
  const current = sources.length
    ? await proof.observe(owner, copy, sources).catch(() => undefined)
    : undefined;
  const sample = { at: time(now), matched: 0, changed: 0, unknown: 0 };
  for (const step of copy.steps) {
    if (effect(step)) {
      const receipt = await inspectReceipt(owner, copy, step, proof);
      sample[receipt]++;
    } else if (external(step) && !consumedReadiness(copy.steps, step)) {
      const check = current?.get(step.label);
      if (!check) sample.unknown++;
      else if (!check.done || check.detail.slice(0, 400) !== step.detail) sample.changed++;
      else sample.matched++;
    }
  }
  if (proof.visible && !(await proof.visible(owner, a))) {
    sample.unknown += sample.matched + sample.changed;
    sample.matched = sample.changed = 0;
  }
  const total = sample.matched + sample.changed + sample.unknown;
  const message =
    'Follow-up: ' +
    sample.matched +
    ' of ' +
    total +
    ' still match, ' +
    sample.changed +
    ' changed or no longer verified, ' +
    sample.unknown +
    ' unavailable. The original report is unchanged.';
  a.audits = [sample, ...(a.audits ?? []).slice(0, 89)];
  a.events.unshift({ at: sample.at, message });
  a.events.length = Math.min(100, a.events.length);
  a.detail = message;
  a.auditWarning = sample.changed || sample.unknown ? message : undefined;
  a.nextCheckAt = now + day < Date.parse(a.expiresAt) ? time(now + day) : undefined;
  if (!a.nextCheckAt) delete a.auditEnabled;
}
