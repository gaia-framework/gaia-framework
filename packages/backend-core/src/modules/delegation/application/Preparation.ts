import { createHash } from 'node:crypto';
import { effect, type Assignment, type Step } from '../domain/Assignment.js';

// A private, deterministic plain-text artifact. No provider writes, model, command or file access.
const header = 'Private preparation report';
const prefix = 'Prepared at ';
const checksum = 'SHA-256 ';
const instant = (ms: number) => new Date(ms).toISOString();

// Keep each field on one line. Neither external text nor pasted titles may introduce new receipt rows.
function field(value: string): string {
  return value.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, ' ').trim();
}

function evidence(step: Step): string {
  if (step.kind === 'manual') return 'Confirmed by you';
  if (step.kind === 'remind') return 'Scheduled · delivery not verified';
  if (step.kind === 'draft-pr') return 'Draft verified';
  if (step.kind === 'workflow') return 'Workflow completed · external effects not verified';
  if (step.kind === 'wait') return 'Time reached';
  if (effect(step)) return 'Release action verified · ' + step.executionId;
  return 'Source checked';
}

function line(step: Step, index: number): string {
  return [
    `${index + 1}. ${field(step.label)}`,
    `${evidence(step)} · ${step.verifiedAt}`,
    field(step.detail),
  ].join(' — ');
}

function digest(a: Assignment, body: string): string {
  const receipts = a.steps.map((s) => [
    s.kind,
    s.status,
    s.version,
    s.authorizedAt,
    s.executionId,
    s.dependsOn,
    s.patch,
  ]);
  const scope = JSON.stringify([
    a.id,
    a.projectId,
    a.assistantId,
    a.goalId,
    a.permission,
    a.expiresAt,
    receipts,
  ]);
  return createHash('sha256').update(scope).update('\n').update(body).digest('hex');
}

export function prepareReport(a: Assignment, now: number): string {
  const body = [header, prefix + instant(now), field(a.objective), ...a.steps.map((step, index) => line(step, index))].join('\n');
  return body + '\n' + checksum + digest(a, body);
}

function validReceipt(step: Step, start: number, end: number, permission: Assignment['permission']): boolean {
  const at = Date.parse(step.verifiedAt ?? '');
  if (!(at >= start && at <= end) || !field(step.label) || !field(step.detail)) return false;
  if (step.kind === 'manual') return step.status === 'confirmed';
  if (step.status !== 'verified') return false;
  if (effect(step)) {
    const approved = Date.parse(step.authorizedAt ?? '');
    const pinned =
      step.kind !== 'workflow' || (Number.isSafeInteger(step.version) && (step.version ?? 0) > 0);
    return (
      (permission === 'review' ||
        (permission === 'release' && !['workflow', 'remind'].includes(step.kind)) ||
        (permission === 'selected' && step.kind === 'remind')) &&
      !!step.executionId &&
      pinned &&
      approved >= start &&
      approved <= at
    );
  }
  if (step.kind === 'patch')
    return !!step.patch && step.detail.includes(createHash('sha256').update(step.patch).digest('hex'));
  if (step.kind === 'wait') return Date.parse(step.label.slice(5)) <= at;
  return true;
}

/** Check the artifact against the source receipts. A digest alone cannot establish a successful outcome. */
export function verifyReport(a: Assignment, report: string): boolean {
  if (a.permission === 'track' || !a.steps.length || !field(a.objective)) return false;
  const rows = report.split('\n');
  if (rows.length !== a.steps.length + 4 || rows[0] !== header || rows[2] !== field(a.objective))
    return false;
  const start = Date.parse(a.createdAt);
  const end = Date.parse(rows[1].slice(prefix.length));
  if (!(end >= start && end <= Date.parse(a.expiresAt)) || rows[1] !== prefix + instant(end)) return false;
  if (!a.steps.every((s, i) => validReceipt(s, start, end, a.permission) && rows[i + 3] === line(s, i)))
    return false;

  const seal = rows.pop();
  return seal === checksum + digest(a, rows.join('\n'));
}
