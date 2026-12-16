import { z } from 'zod';
import { AppError } from '../../../shared/types/errorTypes.js';
import type { Assignment, Step } from '../domain/Assignment.js';
import type { Evidence } from './Ports.js';

const hour = 3_600_000;
const finalCheck = 15 * 60_000;
const reference = z.tuple([
  z.literal('appointment'),
  z.union([z.uuid(), z.string().regex(/^[a-zA-Z0-9_-]{43}$/)]),
  z.string().regex(/^[1-9]\d{0,14}$/),
  z.iso.datetime({ offset: true }),
]);

export function appointmentReference(label: string) {
  const parsed = reference.safeParse(label.split(' '));
  if (!parsed.success) return undefined;
  const [, id, revision, at] = parsed.data;
  return { id, revision: Number(revision), starts: Date.parse(at) };
}

type Scheduled = Step & { executionId: string };

function scheduled(step: Step): step is Scheduled {
  return step.kind === 'remind' && !!step.authorizedAt && !!step.executionId;
}

function gateTime(step: Step, now: number) {
  if (step.kind !== 'appointment' || step.status !== 'verified') return;
  const target = appointmentReference(step.label);
  if (target && target.starts > now) return target.starts;
}

function targets(a: Assignment, now: number) {
  const expiry = Date.parse(a.expiresAt);
  if (a.status !== 'completed' || a.projectId || a.assistantId || !(now < expiry)) return;
  // Preserve step identity. The scheduler binds receipts to positions in the original plan.
  const reminders = a.steps.filter(scheduled).filter((step) => step.status === 'verified');
  const last = reminders.at(-1);
  if (!last) return;
  const gates = a.steps.slice(0, a.steps.indexOf(last)).flatMap((step, index) => {
    const starts = gateTime(step, now);
    return starts ? [{ index, label: step.label, check: starts - finalCheck }] : [];
  });
  if (!gates.length) return;
  const checks = gates.map((gate) => gate.check).filter((at) => at > now);
  const next = Math.min(now + hour, ...checks);
  return {
    appointments: gates.map((gate) => gate.label),
    reminders: reminders.filter((step) => a.steps.indexOf(step) > gates[0].index),
    next: checks.length && next < expiry ? next : undefined,
  };
}

/** Bound follow-up to the original deadline and consent window. */
export function nextAppointmentAudit(a: Assignment, now: number): number | undefined {
  return targets(a, now)?.next;
}

const changed = 'A scheduled reminder changed or needs attention. Review Tasks.';
const unavailable = 'Could not verify the scheduled reminder. Check Tasks.';

async function inspectReminder(owner: string, a: Assignment, step: Scheduled, proof: Evidence) {
  try {
    const status = await proof.inspect(owner, step.executionId, step, a);
    if (status === 'completed') return '';
    return ['cancelled', 'failed', 'needs_attention', 'paused'].includes(status) ? changed : unavailable;
  } catch (error) {
    return error instanceof AppError && error.statusCode === 409 ? changed : unavailable;
  }
}

/** Review only. Never recover, redispatch, cancel or infer delivery from a scheduling receipt. */
export async function inspectAppointment(
  owner: string,
  a: Assignment,
  proof: Evidence,
  now: number,
): Promise<{ message: string; next?: number } | undefined> {
  const due = targets(a, now);
  if (!due) return;
  const { appointments, reminders, next } = due;
  const notes = new Set<string>();
  try {
    if (!(await proof.valid(owner, a)) || (proof.visible && !(await proof.visible(owner, a)))) return;
    const checks = await proof.observe(owner, a, appointments).catch(() => undefined);
    for (const label of appointments) {
      const result = checks?.get(label);
      if (!result) notes.add('Could not verify the original appointment. Check the calendar and reminder.');
      else if (!result.done) notes.add('The appointment time changed. Review the existing reminder.');
    }
    for (const step of reminders) notes.add(await inspectReminder(owner, a, step, proof));
  } catch {
    notes.add('Could not verify access to the appointment and reminder.');
  }
  return { message: [...notes].filter(Boolean).join(' '), next };
}
